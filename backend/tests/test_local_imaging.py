"""Synthetic local volumes exercise the same paths with or without the AI extras."""
import base64
import gzip
import struct
import zlib
from pathlib import Path
from types import SimpleNamespace
from xml.etree import ElementTree

import pytest
from fastapi import HTTPException

from backend.clinical import local_imaging
from backend.clinical.local_imaging import LocalImagingImporter


@pytest.fixture
def importer(tmp_path):
    settings = SimpleNamespace(local_imaging_storage_dir=tmp_path, local_imaging_max_file_bytes=1 << 20)
    return LocalImagingImporter(settings, lambda _: [])


def nifti_bytes(*, paired=False, dims=(2, 3, 4), values=range(24)):
    header = bytearray(368)
    struct.pack_into(">i", header, 0, 348)
    struct.pack_into(">4h", header, 40, 3, *dims)
    struct.pack_into(">hh", header, 70, 4, 16)
    struct.pack_into(">f", header, 108, len(header))
    header[344:348] = b"ni1\0" if paired else b"n+1\0"
    return bytes(header), struct.pack(f">{len(values)}h", *values)


def decode_preview(preview):
    assert preview.media_type == "image/svg+xml"
    svg = ElementTree.fromstring(preview.content)
    image = svg.find("{http://www.w3.org/2000/svg}image")
    encoded = image.attrib["href"].removeprefix("data:image/png;base64,")
    png = base64.b64decode(encoded, validate=True)
    assert png[:8] == b"\x89PNG\r\n\x1a\n"
    width, height = struct.unpack_from(">II", png, 16)
    scanlines = zlib.decompress(png[41:-16])
    assert len(scanlines) == height * (width + 1)
    return [scanlines[start + 1:start + width + 1] for start in range(0, len(scanlines), width + 1)]


@pytest.mark.parametrize("kind", ["nii", "nii.gz", "hdr"])
def test_nifti_pixels_match_in_every_plane_with_bounded_reads(importer, tmp_path, monkeypatch, kind):
    header, data = nifti_bytes(paired=kind == "hdr")
    path = tmp_path / f"study.{kind}"
    entry = {"storedPath": str(path)}
    if kind == "hdr":
        path.write_bytes(header)
        paired = path.with_suffix(".img")
        paired.write_bytes(data)
        entry["pairedStoredPath"] = str(paired)
    else:
        path.write_bytes(gzip.compress(header + data) if kind == "nii.gz" else header + data)
    monkeypatch.setattr(local_imaging, "VOLUME_BLOCK_BYTES", 7)
    monkeypatch.setattr(Path, "read_bytes", lambda self: pytest.fail("unexpected whole-file read"))
    planes = {
        "axial": [[6, 7], [8, 9], [10, 11]],
        "coronal": [[2, 3], [8, 9], [14, 15], [20, 21]],
        "sagittal": [[1, 3, 5], [7, 9, 11], [13, 15, 17], [19, 21, 23]],
    }
    for axis, rows in planes.items():
        preview = importer._nifti_preview(entry, axis=axis, slice_index=1)
        low, high = rows[0][0], rows[-1][-1]
        assert decode_preview(preview) == [
            bytes(round((value - low) / (high - low) * 255) for value in row) for row in rows
        ]
    _, metrics, warnings = importer._analyze_nifti_asset(entry)
    assert not warnings
    assert {m.label: m.value for m in metrics}["Mean intensity"] == "11.5"


@pytest.mark.parametrize("problem", ["truncated", "gzip-trailer", "expansion", "dimensions", "missing-pair"])
def test_invalid_volumes_cannot_return_partial_previews_or_statistics(importer, tmp_path, problem):
    header, data = nifti_bytes(paired=problem == "missing-pair")
    path = tmp_path / "volume.nii"
    if problem == "gzip-trailer":
        path = tmp_path / "volume.nii.gz"
        path.write_bytes(gzip.compress(header + data)[:-5])
    elif problem == "expansion":
        path = tmp_path / "volume.nii.gz"
        importer._settings.local_imaging_max_file_bytes = len(header + data)
        path.write_bytes(gzip.compress(header + data + bytes(8192)))
    elif problem == "dimensions":
        path.write_bytes(nifti_bytes(dims=(2, 0, 4))[0] + data)
    else:
        path.write_bytes(header + data[:-1])

    entry = {"storedPath": str(path)}
    with pytest.raises(HTTPException) as exc_info:
        importer._nifti_preview(entry, slice_index=0)
    assert exc_info.value.status_code == 422
    _, metrics, warnings = importer._analyze_nifti_asset(entry)
    assert warnings
    assert "Mean intensity" not in {metric.label for metric in metrics}


@pytest.mark.parametrize("encoding", ["raw", "gzip"])
def test_nrrd_header_and_analysis_do_not_load_the_full_volume(importer, tmp_path, monkeypatch, encoding):
    path = tmp_path / "study.nrrd"
    header = f"NRRD0005\ntype: short\nsizes: 2 3 4\nendian: big\nencoding: {encoding}\n\n".encode()
    data = struct.pack(">24h", *range(-12, 12))
    path.write_bytes(header + (gzip.compress(data) if encoding == "gzip" else data))
    monkeypatch.setattr(Path, "read_bytes", lambda self: pytest.fail("unexpected whole-file read"))
    monkeypatch.setattr(gzip, "decompress", lambda data: pytest.fail("unexpected unbounded decompression"))
    monkeypatch.setattr(local_imaging, "VOLUME_BLOCK_BYTES", 9)
    assert importer._read_nrrd_header({"storedPath": str(path)})["sizes"] == [2, 3, 4]
    _, metrics, warnings = importer._analyze_nrrd_asset(path)
    assert not warnings
    assert {m.label: m.value for m in metrics}["Intensity range"] == "-12 to 11"


def test_sparse_sampling_remains_bounded_and_rejects_mismatched_bit_depth(importer, tmp_path, monkeypatch):
    header, data = nifti_bytes()
    path = tmp_path / "shorts.nii"
    path.write_bytes(header + data)
    entry = {"storedPath": str(path)}
    monkeypatch.setattr(local_imaging, "LOCAL_ANALYSIS_MAX_VALUES", 4)
    _, metrics, warnings = importer._analyze_nifti_asset(entry)
    assert not warnings
    summary = {item.label: item.value for item in metrics}
    assert summary["Sampled values"] == "4"
    assert summary["Intensity range"] == "0 to 18"
    assert summary["Mean intensity"] == "9"

    bad_header = bytearray(header)
    struct.pack_into(">h", bad_header, 72, 8)
    path.write_bytes(bad_header + data)
    with pytest.raises(HTTPException) as exc_info:
        importer._nifti_preview(entry)
    assert exc_info.value.status_code == 422


def test_nrrd_limits_expansion_and_rejects_unrepresentable_dimensions(importer, tmp_path):
    header = b"NRRD0005\ntype: uint8\nsizes: 1 1 1\nencoding: gzip\n\n"
    path = tmp_path / "large.nrrd"
    path.write_bytes(header + gzip.compress(bytes(8192)))
    importer._settings.local_imaging_max_file_bytes = 1024
    _, metrics, warnings = importer._analyze_nrrd_asset(path)
    assert warnings
    assert "Mean intensity" not in {metric.label for metric in metrics}
    assert importer._parse_nrrd(header.replace(b"1 1 1", b"4294967296 4294967296 2")) is None


def test_local_dicom_never_slices_encapsulated_pixels_as_raw_frames(importer, tmp_path, monkeypatch):
    from pydicom.dataset import FileDataset, FileMetaDataset
    from pydicom.encaps import encapsulate
    from pydicom.uid import CTImageStorage, JPEGBaseline8Bit

    meta = FileMetaDataset()
    meta.TransferSyntaxUID = JPEGBaseline8Bit
    meta.MediaStorageSOPClassUID = CTImageStorage
    meta.MediaStorageSOPInstanceUID = "1.2.3.4"
    dataset = FileDataset(None, {}, file_meta=meta, preamble=bytes(128))
    dataset.PixelData = encapsulate([b"synthetic"])
    path = tmp_path / "encapsulated.dcm"
    dataset.save_as(path, enforce_file_format=True)
    monkeypatch.setattr(importer, "_require_instance_path", lambda *args: path)
    with pytest.raises(HTTPException) as exc_info:
        importer.read_frames("1", "2", "3", [1])
    assert exc_info.value.status_code == 415


def test_local_import_copies_in_chunks_and_discards_rejected_bytes(importer, tmp_path):
    from io import BytesIO

    class BoundedReader(BytesIO):
        def read(self, size=-1):
            assert 0 < size <= local_imaging.VOLUME_BLOCK_BYTES
            return super().read(size)

    importer._settings.local_imaging_max_files = 2
    importer._settings.local_imaging_max_total_bytes = 1 << 20
    content = nifti_bytes()[0] + bytes(3 * local_imaging.VOLUME_BLOCK_BYTES)
    uploads = [
        local_imaging.LocalImagingUploadPart("volume.nii", BoundedReader(content)),
        local_imaging.LocalImagingUploadPart("reject.txt", BoundedReader(b"unknown")),
    ]
    with importer.stage_uploads(uploads) as result:
        assert result.accepted_files == result.rejected_files == 1
    folder = tmp_path / result.import_id
    assert sorted(path.name for path in folder.iterdir()) == ["0001-volume.nii", "manifest.json"]
    assert (folder / "0001-volume.nii").read_bytes() == content
