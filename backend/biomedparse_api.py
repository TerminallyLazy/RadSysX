import asyncio
import base64
import io
import os
import math
import shutil
import sys
import tempfile
import zipfile
from pathlib import Path
from typing import BinaryIO, List, Literal, Optional
from uuid import uuid4

import numpy as np
import pydicom
from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from PIL import Image

REPO_ROOT = Path(__file__).resolve().parents[1]
BP_ROOT = REPO_ROOT / "BiomedParse-2"
MAX_UPLOAD_BYTES = 1024**3
MAX_VOLUME_VOXELS = 512 * 512 * 1024
_inference_lock = asyncio.Lock()


def _load_checkout():
    if BP_ROOT.is_dir() and str(BP_ROOT) not in sys.path:
        sys.path.append(str(BP_ROOT))


router = APIRouter(prefix="/api/biomedparse/v1", tags=["biomedparse"])


# Globals initialized lazily
MODEL_2D = None
MODEL_3D = None

TMP_DIR = REPO_ROOT / "backend" / "tmp" / "biomedparse"


# ------------------------------
# Pydantic response models
# ------------------------------

class Predict2DResult(BaseModel):
    prompt: str
    description: str
    classification_confidence: float = Field(ge=0.0, le=1.0)
    mask_confidence: float = Field(ge=0.0, le=1.0)
    mask_format: Literal["png"] = "png"
    mask: str  # base64 PNG
    heatmap: Optional[str] = None  # base64 PNG


class Predict2DResponse(BaseModel):
    status: Literal["success"]
    results: List[Predict2DResult]


class Predict3DResult(BaseModel):
    prompt: str
    description: str
    presence_confidence: float = Field(ge=0.0, le=1.0)
    mask_confidence: float = Field(ge=0.0, le=1.0)
    mask_format: Literal["npz"] = "npz"
    mask_shape: List[int]
    mask_url: str
    heatmap_url: Optional[str] = None


class Predict3DResponse(BaseModel):
    status: Literal["success"]
    results: List[Predict3DResult]


# ------------------------------
# Slice batch size auto-tuning & heatmap validation
# ------------------------------

def _get_configured_slice_batch_size() -> Optional[int]:
    for key in ("BP_SLICE_BATCH_SIZE", "BP_SLICE_BATCH"):
        val = os.getenv(key)
        if val:
            try:
                n = int(val)
                if n > 0:
                    return n
            except Exception:
                pass
    return None


def _auto_slice_batch_size() -> int:
    import torch

    if not torch.cuda.is_available():
        return 1
    try:
        props = torch.cuda.get_device_properties(0)
        total_mem_gb = props.total_memory / (1024 ** 3)
        if total_mem_gb < 6:
            return 1
        if total_mem_gb < 8:
            return 2
        if total_mem_gb < 12:
            return 3
        if total_mem_gb < 16:
            return 4
        if total_mem_gb < 24:
            return 6
        return 8
    except Exception:
        return 2


def _effective_slice_batch_size(user_specified: Optional[int]) -> int:
    if user_specified and user_specified > 0:
        return int(user_specified)
    env_set = _get_configured_slice_batch_size()
    if env_set:
        return env_set
    return _auto_slice_batch_size()


def _validate_heatmap_npz(npz_path: Path) -> None:
    flag = os.getenv("BP_VALIDATE_HEATMAP", "1")
    if flag not in ("1", "true", "True", "TRUE"):
        return
    try:
        with np.load(npz_path, allow_pickle=False) as data:
            if "prob" not in data.files:
                raise HTTPException(status_code=500, detail="NPZ missing 'prob' key")
            if data["prob"].dtype != np.uint8:
                raise HTTPException(status_code=500, detail="Heatmap 'prob' must be uint8")
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=500, detail="Heatmap artifact validation failed") from None


def _init_model_2d():
    global MODEL_2D
    if MODEL_2D is not None:
        return MODEL_2D

    import torch
    from modeling import build_model
    from modeling.BaseModel import BaseModel as BiomedParseModel
    from utilities.arguments import load_opt_from_config_files
    from utilities.distributed import init_distributed

    opt = load_opt_from_config_files([str(BP_ROOT / "configs/biomedparse_inference.yaml")])
    opt = init_distributed(opt)

    pretrained_pth = "hf_hub:microsoft/BiomedParse"
    model = BiomedParseModel(opt, build_model(opt)).from_pretrained(pretrained_pth).eval()
    if torch.cuda.is_available():
        model = model.cuda()
    MODEL_2D = model
    return MODEL_2D


def _init_model_3d():
    global MODEL_3D
    if MODEL_3D is not None:
        return MODEL_3D

    import hydra
    import torch

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    with hydra.initialize_config_dir(config_dir=str(BP_ROOT / "configs"), version_base=None):
        cfg = hydra.compose(config_name="biomedparse_3D")
    model = hydra.utils.instantiate(cfg, _convert_="object")

    # Checkpoint path
    ckpt_path = os.getenv(
        "BP3D_CKPT",
        str(BP_ROOT / "model_weights" / "biomedparse_3D_AllData_MultiView_edge.ckpt"),
    )
    if not os.path.exists(ckpt_path):
        raise RuntimeError(f"3D checkpoint not found at {ckpt_path}. Set BP3D_CKPT env var.")
    model.load_pretrained(ckpt_path)
    model.to(device)
    model.eval()
    TMP_DIR.mkdir(mode=0o700, parents=True, exist_ok=True)
    MODEL_3D = model
    return MODEL_3D


def _image_from_upload(source: BinaryIO, filename: str) -> Image.Image:
    """Create a 2D PIL RGB image from common formats or DICOM single-frame."""
    name_lower = filename.lower()
    if name_lower.endswith((".dcm", ".dicom")):
        ds = pydicom.dcmread(source)
        if int(getattr(ds, "NumberOfFrames", 1)) != 1 or ds.Rows * ds.Columns > MAX_VOLUME_VOXELS:
            raise HTTPException(422, "Expected a supported single-frame DICOM image")
        pixel_array = ds.pixel_array.astype(np.float32)
        slope = getattr(ds, "RescaleSlope", 1.0)
        intercept = getattr(ds, "RescaleIntercept", 0.0)
        pixel_array = pixel_array * slope + intercept

        # Windowing
        center = getattr(ds, "WindowCenter", None)
        width = getattr(ds, "WindowWidth", None)
        if isinstance(center, pydicom.multival.MultiValue):
            center = center[0]
        if isinstance(width, pydicom.multival.MultiValue):
            width = width[0]
        if center is None or width is None:
            width = float(np.max(pixel_array) - np.min(pixel_array) + 1e-6)
            center = float(np.min(pixel_array) + width / 2.0)

        min_val = center - width / 2.0
        max_val = center + width / 2.0
        pixel_array = np.clip(pixel_array, min_val, max_val)
        img = ((pixel_array - min_val) / (max_val - min_val + 1e-6) * 255.0).astype(np.uint8)
        return Image.fromarray(img).convert("RGB")

    # Standard image
    with Image.open(source) as image:
        return image.convert("RGB")


def _png_base64_from_mask(mask: np.ndarray) -> str:
    """Encode a single-channel 8-bit mask as base64 PNG string."""
    buf = io.BytesIO()
    Image.fromarray(mask).save(buf, format="PNG")
    return base64.b64encode(buf.getvalue()).decode("ascii")


def _infer_2d(source: BinaryIO, prompts: List[str], filename: str, return_heatmap: bool = False, threshold: float = 0.5) -> List[dict]:
    _load_checkout()
    import torch
    from modeling.language.loss import vl_similarity
    from torchvision import transforms

    model = _init_model_2d()

    t = [transforms.Resize((1024, 1024), interpolation=Image.Resampling.BICUBIC)]
    transform = transforms.Compose(t)

    image = _image_from_upload(source, filename)
    width, height = image.size
    image_resize = transform(image)
    image_np = np.asarray(image_resize)
    image_tensor = torch.from_numpy(image_np.copy()).permute(2, 0, 1)
    if torch.cuda.is_available():
        image_tensor = image_tensor.cuda()

    data = {"image": image_tensor, "text": prompts, "height": height, "width": width}
    # Task switches
    model.model.task_switch['spatial'] = False
    model.model.task_switch['visual'] = False
    model.model.task_switch['grounding'] = True
    model.model.task_switch['audio'] = False

    batch_inputs = [data]
    results, image_size, extra = model.model.evaluate_demo(batch_inputs)

    pred_masks = results['pred_masks'][0]  # [num_preds, H', W']
    v_emb = results['pred_captions'][0]
    t_emb = extra['grounding_class']

    # Normalize embeddings and compute similarity
    t_emb = t_emb / (t_emb.norm(dim=-1, keepdim=True) + 1e-7)
    v_emb = v_emb / (v_emb.norm(dim=-1, keepdim=True) + 1e-7)
    temperature = model.model.sem_seg_head.predictor.lang_encoder.logit_scale
    out_prob = vl_similarity(v_emb, t_emb, temperature=temperature)  # [num_preds, num_texts]

    # For each text prompt, choose the best prediction (argmax over preds)
    matched_idx = out_prob.max(0)[1]  # [num_texts]
    selected_masks = pred_masks[matched_idx, :, :]  # [num_texts, H', W']

    # Upsample to original size and sigmoid
    probs = torch.nn.functional.interpolate(selected_masks[None, :], (height, width), mode='bilinear')[0].sigmoid().detach().cpu().numpy()
    # probs shape: [num_texts, H, W]

    # Classification confidence: softmax over preds for each text
    pred_probs = torch.softmax(out_prob, dim=0).max(0)[0].detach().cpu().numpy().tolist()

    results_out = []
    for i, prompt in enumerate(prompts):
        prob = probs[i]
        mask_bin = (prob > float(threshold)).astype(np.uint8) * 255
        mask_conf = float(prob[mask_bin > 0].mean()) if (mask_bin > 0).any() else 0.0
        entry = {
            "prompt": prompt,
            "description": prompt,
            "classification_confidence": float(pred_probs[i]),
            "mask_confidence": mask_conf,
            "mask_format": "png",
            "mask": _png_base64_from_mask(mask_bin),
        }
        if return_heatmap:
            heat = (prob * 255.0).astype(np.uint8)
            entry["heatmap"] = _png_base64_from_mask(heat)
        results_out.append(entry)

    return results_out


def _infer_3d_volume(vol: np.ndarray, prompts: List[str], threshold: float, return_heatmap: bool,
                     slice_batch_size: Optional[int]) -> List[dict]:
    _load_checkout()
    import torch
    from utils import process_input, process_output

    model = _init_model_3d()
    device = next(model.parameters()).device
    # Process to model input
    imgs, pad_width, padded_size, valid_axis = process_input(vol, 512)
    imgs = imgs.to(device).int()

    # Compose text as single string with [SEP]
    text = "[SEP]".join(prompts)

    input_tensor = {
        "image": imgs.unsqueeze(0),  # [1, D, H, W]
        "text": [text],
    }

    with torch.no_grad():
        sbs = _effective_slice_batch_size(slice_batch_size)
        output = model(input_tensor, mode="eval", slice_batch_size=sbs)

    mask_preds = output["predictions"]["pred_gmasks"]  # [N, D, H, W]
    object_existence = output["predictions"]["object_existence"]  # [N, D]

    # Resize to target 512x512 just like reference
    mask_preds = torch.nn.functional.interpolate(mask_preds, size=(512, 512), mode="bicubic", align_corners=False, antialias=True)

    # Apply thresholding using object existence (slice-wise NMS)
    # Implement a conservative post-process: sigmoid and mask by existence>threshold
    mask_probs = mask_preds.sigmoid()
    existence_probs = object_existence.sigmoid()

    # Build volumetric masks per prompt
    results_out = []
    for i, prompt in enumerate(prompts):
        # Some checkpoints may return fewer queries than prompts; guard index
        if i >= mask_probs.shape[0]:
            break
        probs_i = mask_probs[i]  # [D, H, W]
        exist_i = existence_probs[i]  # [D]
        # Gate slices by existence
        keep = (exist_i > threshold).float().view(-1, 1, 1)
        gated = probs_i * keep

        # Recover original geometry
        vol_mask_prob = gated.detach().cpu()
        # Nearest upsample to padded size if needed is handled by process_output (expects int/binary)
        vol_mask_bin = (vol_mask_prob > threshold).int()
        vol_mask_np = process_output(vol_mask_bin, pad_width, padded_size, valid_axis)
        heatmap_url: Optional[str] = None
        if return_heatmap:
            # Recover probability volume and persist as NPZ (uint8 0-255)
            vol_prob_np = process_output(vol_mask_prob, pad_width, padded_size, valid_axis)
            vol_prob_u8 = (np.clip(vol_prob_np, 0.0, 1.0) * 255.0).astype(np.uint8)
            prob_id = uuid4().hex
            prob_path = TMP_DIR / f"prob_{prob_id}.npz"
            np.savez_compressed(str(prob_path), prob=vol_prob_u8)
            heatmap_url = f"{router.prefix}/files/{prob_path.name}"
            _validate_heatmap_npz(prob_path)

        # Confidences
        presence_conf = float(exist_i.max().item())
        mask_conf = float(vol_mask_prob[vol_mask_bin > 0].mean().item()) if (vol_mask_bin > 0).any() else 0.0

        # Persist as NPZ
        file_id = uuid4().hex
        out_path = TMP_DIR / f"seg_{file_id}.npz"
        np.savez_compressed(str(out_path), seg=vol_mask_np.astype(np.uint8))

        result_entry = {
            "prompt": prompt,
            "description": prompt,
            "presence_confidence": presence_conf,
            "mask_confidence": mask_conf,
            "mask_format": "npz",
            "mask_shape": list(vol_mask_np.shape),
            "mask_url": f"{router.prefix}/files/{out_path.name}",
        }
        if heatmap_url:
            result_entry["heatmap_url"] = heatmap_url
        results_out.append(result_entry)

    return results_out


def _infer_3d_nifti(source: BinaryIO, prompts: List[str], **options) -> List[dict]:
    import nibabel as nib

    suffix = ".nii.gz" if source.read(2) == b"\x1f\x8b" else ".nii"
    source.seek(0)
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / f"volume{suffix}"
        with path.open("wb") as target:
            shutil.copyfileobj(source, target)
        image = nib.load(path)
        if len(image.shape) != 3 or min(image.shape) <= 0 or math.prod(image.shape) > MAX_VOLUME_VOXELS:
            raise HTTPException(422, "Expected a supported 3D NIfTI volume")
        return _infer_3d_volume(image.get_fdata(dtype=np.float32), prompts, **options)


def _stack_dicom_series(source: BinaryIO) -> np.ndarray:
    slices = []
    geometry = None
    with zipfile.ZipFile(source) as archive:
        members = archive.infolist()
        if len(members) > 4096 or sum(entry.file_size for entry in members) > MAX_UPLOAD_BYTES:
            raise HTTPException(413, "DICOM archive exceeds the import limit")
        for entry in members:
            if entry.is_dir() or Path(entry.filename).name.upper() == "DICOMDIR":
                continue
            with archive.open(entry) as stream:
                if not entry.filename.lower().endswith((".dcm", ".dicom")):
                    if stream.read(132)[128:] != b"DICM":
                        continue
                    stream.seek(0)
                ds = pydicom.dcmread(stream)
            if "PixelData" not in ds:
                continue
            if int(getattr(ds, "NumberOfFrames", 1)) != 1 or ds.SamplesPerPixel != 1:
                raise HTTPException(422, "Expected single-frame grayscale slices")
            if ds.Rows * ds.Columns * (len(slices) + 1) > MAX_VOLUME_VOXELS:
                raise HTTPException(413, "DICOM volume exceeds the import limit")
            position = getattr(ds, "ImagePositionPatient", None)
            orientation = tuple(getattr(ds, "ImageOrientationPatient", ()))
            if position is not None and len(orientation) == 6:
                normal = np.cross(orientation[:3], orientation[3:])
                order = float(np.dot(position, normal))
                order_by = "position"
            elif "SliceLocation" in ds:
                order, order_by = float(ds.SliceLocation), "location"
            elif "InstanceNumber" in ds:
                order, order_by = float(ds.InstanceNumber), "instance"
            else:
                raise HTTPException(422, "Missing DICOM slice ordering")
            current = (ds.StudyInstanceUID, ds.SeriesInstanceUID, ds.Rows, ds.Columns,
                       orientation, tuple(getattr(ds, "PixelSpacing", ())), order_by)
            if geometry is not None and geometry != current:
                raise HTTPException(422, "Expected one DICOM series with consistent geometry")
            geometry = current
            pixels = ds.pixel_array.astype(np.float32)
            pixels *= float(getattr(ds, "RescaleSlope", 1.0))
            pixels += float(getattr(ds, "RescaleIntercept", 0.0))
            slices.append((order, pixels))
    if not slices or len({order for order, _ in slices if math.isfinite(order)}) != len(slices):
        raise HTTPException(422, "Expected uniquely ordered DICOM slices")
    slices.sort(key=lambda item: item[0])
    return np.stack([pixels for _, pixels in slices])


def _infer_3d_dicom_zip(source: BinaryIO, prompts: List[str], **options) -> List[dict]:
    return _infer_3d_volume(_stack_dicom_series(source), prompts, **options)


def _read_prompts(prompts: list[str] | None = Form(None),
                  query: list[str] | None = Query(None, alias="prompts")) -> list[str]:
    if prompts and query:
        raise HTTPException(400, "Supply prompts in the form or query, not both")
    values = [value.strip() for value in (prompts or query or []) if value.strip()]
    if not values:
        raise HTTPException(400, "No prompts provided")
    return values


async def _predict(function, label: str, file: UploadFile, prompts: list[str], **options):
    if file.size == 0:
        raise HTTPException(400, "Empty image upload")
    if file.size is not None and file.size > MAX_UPLOAD_BYTES:
        raise HTTPException(413, "File exceeds the import limit")
    # Both shared models mutate inference state. Keep the event loop free while they run.
    async with _inference_lock:
        try:
            results = await run_in_threadpool(function, file.file, prompts, **options)
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(500, f"{label} inference failed") from None
    return {"status": "success", "results": results}


@router.post("/predict-2d", response_model=Predict2DResponse)
async def predict_2d(file: UploadFile = File(...), prompts: list[str] = Depends(_read_prompts),
                     return_heatmap: bool = Query(False), threshold: float = Query(0.5, ge=0, le=1)):
    return await _predict(_infer_2d, "2D", file, prompts, filename=file.filename or "",
                          threshold=threshold, return_heatmap=return_heatmap)


@router.post("/predict-3d-nifti", response_model=Predict3DResponse)
async def predict_3d_nifti(file: UploadFile = File(...), prompts: list[str] = Depends(_read_prompts),
                           threshold: float = Query(0.5, ge=0, le=1), return_heatmap: bool = Query(False),
                           slice_batch_size: int | None = Query(None, gt=0)):
    if not (file.filename or "").lower().endswith((".nii", ".nii.gz")):
        raise HTTPException(400, "Expected a NIfTI file (.nii or .nii.gz)")
    return await _predict(_infer_3d_nifti, "3D NIfTI", file, prompts, threshold=threshold,
                          return_heatmap=return_heatmap, slice_batch_size=slice_batch_size)


@router.post("/predict-3d-dicom", response_model=Predict3DResponse)
async def predict_3d_dicom(file: UploadFile = File(...), prompts: list[str] = Depends(_read_prompts),
                           threshold: float = Query(0.5, ge=0, le=1), return_heatmap: bool = Query(False),
                           slice_batch_size: int | None = Query(None, gt=0)):
    if not (file.filename or "").lower().endswith(".zip"):
        raise HTTPException(400, "Expected a ZIP containing a DICOM series")
    return await _predict(_infer_3d_dicom_zip, "3D DICOM", file, prompts, threshold=threshold,
                          return_heatmap=return_heatmap, slice_batch_size=slice_batch_size)


@router.get("/health")
def health() -> dict:
    try:
        import torch
    except (ImportError, OSError):
        raise HTTPException(status_code=503, detail="Inference runtime unavailable") from None
    gpu = torch.cuda.is_available()
    return {"status": "healthy", "gpu_available": gpu}


def _artifact(name: str) -> Path:
    if not name.endswith(".npz") or "\x00" in name:
        raise HTTPException(status_code=400, detail="Expected .npz filename")
    if name != Path(name).name or (TMP_DIR / name).is_symlink():
        raise HTTPException(403, "Access denied")
    npz_path = TMP_DIR / name
    try:
        npz_path = npz_path.resolve()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid path")
    if npz_path.parent != TMP_DIR.resolve():
        raise HTTPException(status_code=403, detail="Access denied")
    if not npz_path.is_file():
        raise HTTPException(status_code=404, detail="File not found")
    return npz_path


@router.get("/files/{name}")
async def download_npz(name: str):
    return FileResponse(_artifact(name), media_type="application/octet-stream", filename=name,
                        headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"})


@router.get("/fetch-npz")
def fetch_npz(name: str, key: str = "seg"):
    npz_path = _artifact(name)
    try:
        with np.load(npz_path, allow_pickle=False) as data:
            if key not in data.files:
                raise HTTPException(status_code=400, detail="Key not in NPZ")
            arr = data[key]
        # ensure uint8 for compact transfer
        if arr.dtype != np.uint8:
            arr = np.clip(arr, 0, 255).astype(np.uint8)
        b = arr.tobytes(order="C")
        b64 = base64.b64encode(b).decode("ascii")
        return {
            "shape": list(arr.shape),
            "dtype": "uint8",
            "data_base64": b64,
        }
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=500, detail="Failed to read NPZ") from None

