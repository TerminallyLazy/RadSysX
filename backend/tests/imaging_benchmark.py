"""Opt-in synthetic check. Run python -m pytest -q -s backend/tests/imaging_benchmark.py."""
import asyncio
import gzip
import hashlib
import random
import statistics
import struct
import time
import tracemalloc
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory

import pydicom
import pytest

from backend.clinical.local_imaging import LocalImagingUploadPart
from backend.tests.test_local_imaging import decode_preview


def measure(label, operation):
    operation()
    samples = []
    for _ in range(5):
        start = time.perf_counter()
        operation()
        samples.append(time.perf_counter() - start)
    tracemalloc.start()
    try:
        result = operation()
        peak = tracemalloc.get_traced_memory()[1]
    finally:
        tracemalloc.stop()
    print(f"{label}: {statistics.median(samples) * 1000:.2f} ms median, {peak / 2**20:.2f} MiB Python peak")
    return result


@pytest.fixture
def store(monkeypatch):
    from backend import server

    with TemporaryDirectory() as folder:
        monkeypatch.setattr(server.settings, "local_imaging_enabled", True)
        monkeypatch.setattr(server.settings, "local_imaging_storage_dir", folder)
        yield Path(folder)


def test_synthetic_nifti_preview(store):
    from backend import server
    from backend.tests.test_clinical_platform import make_test_nifti_bytes

    importer = server.local_imaging_importer
    header = bytearray(make_test_nifti_bytes()[:352])
    struct.pack_into("<3h", header, 42, 512, 512, 128)
    struct.pack_into("<2h", header, 70, 512, 16)
    raw, packed = store / "sample.nii", store / "sample.nii.gz"
    rng = random.Random(318)
    with raw.open("wb") as file, gzip.open(packed, "wb", compresslevel=1) as compressed:
        file.write(header)
        compressed.write(header)
        for _ in range(128):
            block = rng.randbytes(512 * 512 * 2)
            file.write(block)
            compressed.write(block)
    for axis in ("axial", "coronal", "sagittal"):
        def preview(path):
            return importer._nifti_preview({"storedPath": str(path)}, axis=axis)

        plain = measure(f"NIFTI {axis}", lambda: preview(raw))
        zipped = measure(f"Gzip {axis}", lambda: preview(packed))
        assert decode_preview(plain) == decode_preview(zipped)


def test_synthetic_dicom_delivery(store):
    from backend import server
    from backend.tests.test_clinical_platform import make_test_dicom_bytes

    dataset = pydicom.dcmread(BytesIO(make_test_dicom_bytes()))
    dataset.Rows = dataset.Columns = 512
    dataset.BitsAllocated = dataset.BitsStored = 16
    dataset.HighBit = 15
    dataset.NumberOfFrames = 128
    frame_bytes = dataset.Rows * dataset.Columns * 2
    dataset.PixelData = b"".join(bytes([index]) * frame_bytes for index in range(128))
    path = store / "synthetic.dcm"
    dataset.save_as(path, enforce_file_format=True)
    ids = dataset.StudyInstanceUID, dataset.SeriesInstanceUID, dataset.SOPInstanceUID
    actor = server.session_manager.issue_for_username("demo-radiologist")
    with path.open("rb") as source:
        server.clinical_service.import_local_imaging([LocalImagingUploadPart(path.name, source)], actor, "localhost")

    async def digest(endpoint, *args):
        response = await endpoint(*ids, *args)
        sha = hashlib.sha256()
        async for part in response.body_iterator:
            if not part.startswith(b"--radsysx-local-") and part != b"\r\n":
                sha.update(part)
        return sha.digest()

    with path.open("rb") as source:
        expected = hashlib.file_digest(source, "sha256").digest()
    assert measure("Instance", lambda: asyncio.run(digest(server.local_dicomweb_instance))) == expected
    bulk = measure("Bulk pixels", lambda: asyncio.run(digest(server.local_dicomweb_bulkdata, "7FE00010")))
    assert bulk == hashlib.sha256(dataset.PixelData).digest()
    del dataset.PixelData
    reverse = ",".join(str(i) for i in range(128, 0, -1))
    frames = measure("Frames reversed", lambda: asyncio.run(digest(server.local_dicomweb_frames, reverse)))
    expected = hashlib.sha256()
    for index in reversed(range(128)):
        expected.update(bytes([index]) * frame_bytes)
    assert frames == expected.digest()
