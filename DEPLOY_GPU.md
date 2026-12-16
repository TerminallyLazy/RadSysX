# BioMedParse research runtime

The optional research API accepts synthetic or deidentified images. Keep it on loopback or behind a private authenticated gateway. It has no clinical session checks and does not write results to the clinical archive.

## Prepare a research host

1. Start with the Python 3.12 research environment in [README.md](README.md). The research manifest supplies the web server, NumPy, Pillow, pydicom and NiBabel. It does not install GPU drivers, PyTorch, model code or weights.
2. Place the operator-approved BioMedParse checkout at `BiomedParse-2/` in the repository root. Follow its installation guide for a matching CUDA, PyTorch, torchvision and model dependency set. Run `.venv-research/bin/python -m pip check` after installing the model dependencies. Keep this environment separate from the desktop AI runtime.
3. For 2D inference, the checkout must provide `configs/biomedparse_inference.yaml`, `modeling` and `utilities`. The loader requests `hf_hub:microsoft/BiomedParse` on first use, which can require network access. For 3D inference, supply the matching Hydra configuration `configs/biomedparse_3D.yaml`, preprocessing utilities and a trusted checkpoint.
4. Check the GPU on the target host with `nvidia-smi`. Set the absolute checkpoint path and run the research service from the repository root.

```bash
export RADSYSX_APP_MODE=research
export BP3D_CKPT=/opt/weights/biomedparse_3D_AllData_MultiView_edge.ckpt
.venv-research/bin/python -m uvicorn backend.server:app --host 127.0.0.1 --port 8000 --no-access-log
```

For a remote GPU host, forward the port from a trusted workstation using `ssh -N -L 8000:127.0.0.1:8000 user@gpu-host`. The clinical Compose stack does not install or activate this service.

## Verify the API

```bash
base=http://127.0.0.1:8000/api/biomedparse/v1
curl -fsS "$base/health"
curl -fsS -F 'file=@synthetic.png' -F 'prompts=liver' "$base/predict-2d?threshold=0.5"
curl -fsS -F 'file=@synthetic.nii.gz' -F 'prompts=liver' "$base/predict-3d-nifti?return_heatmap=true"
curl -fsS -F 'file=@synthetic.zip' -F 'prompts=liver' "$base/predict-3d-dicom"
```

- A 404 can mean that the mode is governed or the image dependencies are absent. A 503 on health means the PyTorch runtime is unavailable. Health reports CUDA availability only. Verify each model with its own inference request.
- Repeat the form field `prompts` once per prompt. Legacy clients may pass repeated query values instead. Use the form to keep prompt text out of URLs. Use `threshold` between 0 and 1 and a positive `slice_batch_size` to override the automatic 3D batch size. Lower `BP_SLICE_BATCH_SIZE` if device memory is limited.
- The API accepts up to 1 GiB per upload. The expanded ZIP limit is also 1 GiB with at most 4,096 entries. Supply one consistently ordered series of single-frame grayscale slices. The 3D input limit is 268,435,456 voxels. NIfTI accepts both `.nii` and `.nii.gz`.
- 3D masks and optional probability maps are generated under `backend/tmp/biomedparse/`. The result links point to `/api/biomedparse/v1/files/{name}`. The viewer reads them through `GET /api/biomedparse/v1/fetch-npz?name={name}&key=seg` or `key=prob`. Treat result URLs as private. Heatmap validation is on by default. Arrange private storage and retention on the research host. The server does not automatically purge these files.
- The optional [smoke script](test-biomedparse.py) reads local samples from `test-data/2d/` and `test-data/nifti/`. Run it against a prepared model service only with approved synthetic files. The offline test suite uses synthetic inputs and substitutes the model.
