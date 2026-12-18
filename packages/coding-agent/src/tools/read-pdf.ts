import type { ToolSession } from "../sdk";
import { ToolError } from "./tool-errors";

const PDF_IMAGE_MEMBER_RE = /^(.*\.pdf):(.*)$/i;
const PDF_PAGE_MEMBER_RE = /^(?:p|page[-_]?)(\d+)(?:[-_].*)?\.png$/i;

export interface PdfImageReadTarget {
	pdfPath: string;
	member: string;
	page: number;
}

export interface PdfPageReadOptions {
	readPath: string;
	absolutePdfPath: string;
	page: number;
	pdfFileSize: number;
	question?: string;
	suffixResolution?: { from: string; to: string };
	signal?: AbortSignal;
}

export interface PdfScreenshotResult {
	dest: string;
	mimeType: string;
	bytes: Uint8Array;
}

export function splitPdfImageReadPath(readPath: string): PdfImageReadTarget | null {
	const match = PDF_IMAGE_MEMBER_RE.exec(readPath);
	if (!match) return null;
	const member = match[2]!;
	const page = Number(PDF_PAGE_MEMBER_RE.exec(member)?.[1] ?? 1);
	return { pdfPath: match[1]!, member, page: Number.isSafeInteger(page) && page > 0 ? page : 1 };
}

/** Headless PDF page rendering is disabled in kcode offline/intranet builds. */
export async function renderPdfPageScreenshot(
	_session: ToolSession,
	_absolutePdfPath: string,
	_page: number,
	_signal?: AbortSignal,
): Promise<PdfScreenshotResult> {
	throw new ToolError("PDF rendering is disabled in kcode offline/intranet builds.");
}
