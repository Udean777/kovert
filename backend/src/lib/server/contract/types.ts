export const PDF_CORE_TOOLS = new Set(["compress-pdf", "protect-pdf"]);
export const PDF_INTEROP_TOOLS = new Set([
  "pdf-to-docx",
  "pdf-to-xlsx",
  "unlock-pdf",
]);
export const OFFICE_TOOLS = new Set([
  "docx-to-pdf",
  "pptx-to-pdf",
  "xlsx-to-pdf",
]);
export const MEDIA_TOOLS = new Set([
  "extract-audio",
  "video-to-gif",
  "compress-video",
  "convert-video",
  "convert-audio",
  "trim-video",
  "mute-video",
]);

export type PdfCoreTool = "compress-pdf" | "protect-pdf";
export type PdfInteropTool = "pdf-to-docx" | "pdf-to-xlsx" | "unlock-pdf";
export type OfficeTool = "docx-to-pdf" | "pptx-to-pdf" | "xlsx-to-pdf";
export type MediaTool =
  | "extract-audio"
  | "video-to-gif"
  | "compress-video"
  | "convert-video"
  | "convert-audio"
  | "trim-video"
  | "mute-video";
export type JobTool = PdfCoreTool | PdfInteropTool | OfficeTool | MediaTool | "pipeline-probe";

export type UntrustedJobEnvelope = {
  version: 1;
  jobId: string;
  tool: string;
  filename?: string;
  options?: unknown;
};

export type JobEnvelope = Omit<UntrustedJobEnvelope, "tool"> & (
  | { tool: PdfCoreTool }
  | { tool: PdfInteropTool }
  | { tool: OfficeTool }
  | { tool: MediaTool }
  | { tool: "pipeline-probe" }
);

export type ProcessorOutput = {
  outputPath: string;
  outputName: string;
  mediaType: string;
  headers?: Record<string, string>;
};

export type ProcessorConfig = {
  compressPdfEnabled: boolean;
  protectPdfEnabled: boolean;
  officeToPdfEnabled: boolean;
  mediaFfmpegEnabled: boolean;
  pdfInteropEnabled: boolean;
  pipelineProbeEnabled: boolean;
};

export function processorConfig(
  env: NodeJS.ProcessEnv = process.env,
): ProcessorConfig {
  const enabled = (name: string, fallback = false) => {
    const value = env[name];
    return value === undefined ? fallback : value.toLowerCase() === "true";
  };

  return {
    compressPdfEnabled: enabled("COMPRESS_PDF_ENABLED"),
    protectPdfEnabled: enabled("PROTECT_PDF_ENABLED"),
    officeToPdfEnabled: enabled("OFFICE_TO_PDF_ENABLED"),
    mediaFfmpegEnabled: enabled("MEDIA_FFMPEG_ENABLED"),
    pdfInteropEnabled: enabled("PDF_INTEROP_ENABLED", true),
    pipelineProbeEnabled: enabled("PIPELINE_PROBE_ENABLED"),
  };
}
