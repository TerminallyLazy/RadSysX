import React, { useCallback, useState, useMemo } from 'react';
import { useDropzone, type DropzoneProps } from 'react-dropzone';
import { Upload, X, FileImage, Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { LoadedImage } from '@/lib/types';

interface ImageSeriesUploadProps {
  images: LoadedImage[];
  onUploadComplete: (files: File[]) => void | Promise<void>;
  maxFiles?: number;
  acceptedFileTypes?: string[];
}

export function ImageSeriesUpload({
  images,
  onUploadComplete,
  maxFiles = 500,
  acceptedFileTypes,
}: ImageSeriesUploadProps) {
  const [isUploading, setIsUploading] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const updateSelection = useCallback(async (files: File[]) => {
    setIsUploading(true);
    setFailure(null);
    try {
      await onUploadComplete(files);
    } catch {
      setFailure('Cannot read this selection. Choose supported, nonempty image files.');
    } finally {
      setIsUploading(false);
    }
  }, [onUploadComplete]);

  const acceptMapping = useMemo<Record<string, string[]>>(() => {
    const defaultAccept: Record<string, string[]> = {
      'application/dicom': ['.dcm', '.DCM'],
      'image/dicom': ['.dcm', '.DCM'],
      'image/png': ['.png', '.PNG'],
      'application/nifti': ['.nii', '.nii.gz'],
      'image/nifti': ['.nii', '.nii.gz']
    };

    if (!acceptedFileTypes || acceptedFileTypes.length === 0) {
      return defaultAccept;
    }

    const customAccept: Record<string, string[]> = {};

    Object.entries(defaultAccept).forEach(([mime, extArr]) => {
      const filtered = extArr.filter((ext) => acceptedFileTypes.includes(ext));
      if (filtered.length) {
        customAccept[mime] = filtered;
      }
    });

    // Se nessuna corrispondenza, fallback al default
    return Object.keys(customAccept).length ? customAccept : defaultAccept;
  }, [acceptedFileTypes]);

  const dropzoneOptions: DropzoneProps = {
    onDropAccepted: updateSelection,
    onDropRejected: () => setFailure(`Choose up to ${maxFiles} supported files.`),
    disabled: isUploading,
    maxFiles,
    multiple: true,
    accept: acceptMapping,
  };

  const { getRootProps, getInputProps, isDragActive } = useDropzone(dropzoneOptions);

  const removeFile = (index: number) => {
    void updateSelection(images.filter((_, i) => i !== index).map(image => image.file));
  };

  return (
    <div className="w-full space-y-4">
      <div
        {...getRootProps()}
        className={cn(
          "border-2 border-dashed rounded-lg p-8 text-center cursor-pointer transition-colors",
          isDragActive 
            ? "border-[#4cedff] bg-[#4cedff]/10" 
            : "border-[#2D3848] hover:border-[#4cedff]/50"
        )}
      >
        <input {...getInputProps()} />
        <div className="flex flex-col items-center gap-2">
          <Upload className="h-8 w-8 text-[#4cedff]" />
          <p className="text-sm text-foreground/80">
            {isDragActive
              ? "Drop the files here..."
              : "Drag & drop image files here, or click to select"}
          </p>
          <p className="text-xs text-foreground/60">
            Supports DICOM (.dcm), PNG and NIfTI files
          </p>
        </div>
      </div>

      {failure && <p role="alert" className="text-sm text-red-400">{failure}</p>}
      {isUploading && (
        <div role="status" className="flex items-center gap-2 text-sm">
          <Loader2 className="h-4 w-4 animate-spin text-[#4cedff]" />
          Reading files locally…
        </div>
      )}

      {images.length > 0 && (
        <div className="space-y-2">
          <p className="text-sm font-medium text-foreground/80">
            Selected files ({images.length})
          </p>
          <div className="max-h-60 overflow-y-auto space-y-2">
            {images.map(({ file }, index) => (
              <div
                key={`${file.name}-${index}`}
                className="flex items-center justify-between p-2 bg-[#1b2237] rounded-md"
              >
                <div className="flex items-center gap-2">
                  <FileImage className="h-4 w-4 text-[#4cedff]" />
                  <span className="text-sm text-foreground/80 truncate max-w-[200px]">
                    {file.name}
                  </span>
                  <span className="text-xs text-foreground/60">
                    ({(file.size / 1024 / 1024).toFixed(2)} MB)
                  </span>
                </div>
                <button
                  disabled={isUploading}
                  onClick={() => removeFile(index)}
                  className="p-1 hover:bg-[#2D3848] rounded-md text-foreground/60 hover:text-[#4cedff]"
                  aria-label={`Remove ${file.name}`}
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
} 