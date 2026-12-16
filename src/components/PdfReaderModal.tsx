import React, { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { ChevronLeft, Download, ExternalLink, FileText, X } from 'lucide-react';
import { useDevicePlatform } from '../hooks/useDevicePlatform';
import { resolvePdfBlob } from '../lib/firestoreDb';
import { formatBytes } from '../lib/offlineAudioVault';
import type { PdfMaterialItem } from '../types';

interface PdfReaderModalProps {
  pdf: PdfMaterialItem;
  onClose: () => void;
}

export const PdfReaderModal: React.FC<PdfReaderModalProps> = ({
  pdf,
  onClose,
}) => {
  const { isIOS, isAndroid } = useDevicePlatform();
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let createdUrl: string | null = null;

    async function loadPdf() {
      try {
        const { blob } = await resolvePdfBlob(pdf);
        if (!active) return;
        createdUrl = URL.createObjectURL(
          new Blob([blob], { type: 'application/pdf' })
        );
        setBlobUrl(createdUrl);
        setLoading(false);
      } catch (err) {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Unable to open PDF.');
        setLoading(false);
      }
    }

    loadPdf();

    return () => {
      active = false;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [pdf.id]);

  const handleDownload = () => {
    if (!blobUrl) return;
    const link = document.createElement('a');
    link.href = blobUrl;
    const safeName = pdf.title.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 64);
    link.download = `${safeName}.pdf`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.18 }}
      className={`fixed inset-0 z-50 d-flex justify-content-center bg-[#120B08]/70 dark:bg-black/85 backdrop-blur-xs ${
        isIOS || isAndroid
          ? 'align-items-end align-items-sm-center p-0 p-sm-4'
          : 'align-items-center p-2 p-sm-4'
      }`}
    >
      <motion.div
        initial={
          isIOS || isAndroid
            ? { opacity: 0, y: 36 }
            : { opacity: 0, scale: 0.97, y: 10 }
        }
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={
          isIOS || isAndroid
            ? { opacity: 0, y: 36 }
            : { opacity: 0, scale: 0.97, y: 10 }
        }
        transition={
          isIOS
            ? { type: 'spring', stiffness: 380, damping: 32 }
            : { duration: 0.22, ease: [0.16, 1, 0.3, 1] }
        }
        className={`card d-flex flex-column h-[92dvh] sm:h-[90dvh] w-100 max-w-5xl overflow-hidden bg-[#FFFFFF] dark:bg-[#1C120D] border border-[#E6D9CC] dark:border-[#3D281D] shadow-2xl pb-safe ${
          isIOS || isAndroid
            ? 'rounded-t-[24px] rounded-b-none sm:rounded-[20px]'
            : ''
        }`}
      >
        <div
          className={`card-header d-flex flex-wrap align-items-center justify-content-between gap-2 gap-sm-3 py-3 px-3.5 px-sm-4 border-bottom border-[#E6D9CC] dark:border-[#3D281D] ${
            isIOS
              ? 'ios-glass-header'
              : 'bg-[#FFFFFF] dark:bg-[#1C120D]'
          }`}
        >
          <div className="d-flex align-items-center gap-2.5 gap-sm-3 min-w-0 flex-grow-1">
            {isIOS && (
              <button
                type="button"
                onClick={onClose}
                className="btn btn-link p-1 d-inline-flex align-items-center text-xs fw-semibold text-[#5C3A21] dark:text-[#D4A373] shrink-0"
                aria-label="Close PDF viewer"
              >
                <ChevronLeft className="h-5 w-5" />
                <span>Done</span>
              </button>
            )}
            <div className="d-flex h-10 w-10 shrink-0 align-items-center justify-content-center rounded-3 bg-[#F3ECE4] dark:bg-[#261912] border border-[#E6D9CC] dark:border-[#4A3123] text-[#5C3A21] dark:text-[#D4A373]">
              <FileText className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h3 className="text-xs sm:text-sm fw-bold truncate text-[#2B1810] dark:text-white">
                {pdf.title}
              </h3>
              <p className="text-[11px] sm:text-xs truncate text-[#6F4E37] dark:text-[#C9B29F]">
                {pdf.courseCode ? `${pdf.courseCode} · ` : ''}
                {pdf.category} · {pdf.academicLevel} ·{' '}
                <span className="font-mono-tabular">
                  {formatBytes(pdf.fileSizeBytes)}
                </span>
              </p>
            </div>
          </div>

          <div className="d-flex flex-wrap align-items-center gap-1.5 gap-sm-2 shrink-0">
            {blobUrl && (
              <>
                <button
                  type="button"
                  onClick={handleDownload}
                  className="btn btn-success btn-sm d-inline-flex align-items-center gap-1.5 px-3 py-1.5 text-xs"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Download<span className="d-none d-sm-inline"> PDF</span></span>
                </button>
                <a
                  href={blobUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn btn-outline-secondary btn-sm d-inline-flex align-items-center gap-1.5 px-3 py-1.5 text-xs border-[#E6D9CC] dark:border-[#3D281D]"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span>Open<span className="d-none d-sm-inline"> in New Tab</span></span>
                </a>
              </>
            )}
            {!isIOS && (
              <button
                type="button"
                onClick={onClose}
                className="btn btn-outline-secondary btn-sm p-2 min-h-[38px] min-w-[38px] border-[#E6D9CC] dark:border-[#3D281D]"
                aria-label="Close PDF viewer"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>

        <div className="position-relative flex-grow-1 d-flex flex-column bg-[#FAF7F3] dark:bg-[#120B08] overflow-hidden">
          {isIOS && blobUrl && !loading && !error && (
            <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 px-3 py-2 bg-[#F3ECE4] dark:bg-[#261912] border-bottom border-[#E6D9CC] dark:border-[#3D281D] text-xs">
              <span className="text-[#5C3A21] dark:text-[#E7D8C9]">
                On iPhone/iPad, open full screen to scroll all pages smoothly.
              </span>
              <a
                href={blobUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-success btn-sm d-inline-flex align-items-center gap-1.5 px-3 py-1 text-xs fw-semibold"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Open Full PDF
              </a>
            </div>
          )}
          {loading && (
            <div className="d-flex flex-grow-1 align-items-center justify-content-center text-sm text-[#6F4E37] dark:text-[#C9B29F]">
              Loading PDF document...
            </div>
          )}
          {error && (
            <div className="d-flex flex-grow-1 align-items-center justify-content-center p-4 text-sm text-red-600 dark:text-red-400">
              {error}
            </div>
          )}
          {blobUrl && !loading && !error && (
            <div className="flex-grow-1 overflow-auto">
              <iframe
                src={blobUrl}
                title={pdf.title}
                className="w-100 h-100 border-0"
              />
            </div>
          )}
        </div>
      </motion.div>
    </motion.div>
  );
};
