import { isRecord } from "@oh-my-pi/pi-utils/type-guards";
import { classifyModel } from "../identity";
import { resolveCascade, resolveCascadeCatalogAxis } from "./cascade";
import type { ModelIdentity } from "./types";

export type ImageDetail = "auto" | "low" | "high" | "original";

export interface ImageSize {
	width: number;
	height: number;
}

export interface PatchSizing {
	maxEdge: number;
	patchBudget?: number;
}

export interface GridPatchTokenization {
	regime: "grid-patch";
	multiplier: number;
	low: PatchSizing;
	high: PatchSizing;
	original: PatchSizing;
	auto: "high" | "original";
	verified?: boolean;
}

export interface DownsampledPatchTokenization {
	regime: "downsampled-patch";
	patchSize: number;
	downsample: number;
	maxTokens: number;
	minPixels: number;
	verified?: boolean;
}

export type ImageTokenization =
	| GridPatchTokenization
	| { regime: "tile-patch"; maxEdge: number; maxTokens: number; verified?: boolean }
	| DownsampledPatchTokenization
	| { regime: "fixed"; tokens: number; verified?: boolean };

export interface ImageTokenizationTarget {
	provider?: string;
	api?: string;
	id?: string;
	requestModelId?: string;
	providerType?: string;
	identity?: ModelIdentity;
}

function resolveTarget(target: ImageTokenizationTarget) {
	const model = target.requestModelId ?? target.id ?? "";
	const provider = target.providerType ?? target.provider ?? "";
	const identity = target.identity ?? classifyModel(provider, model, { lenient: true });
	return {
		provider,
		api: target.api ?? "",
		model,
		reasoning: false,
		class: identity.class,
		...(identity.family !== undefined && { family: identity.family }),
		...(identity.revision !== undefined && { revision: identity.revision }),
	};
}

function resolveImageAxes(target: ImageTokenizationTarget) {
	return resolveCascade(resolveTarget(target)).catalog;
}

export function resolveImageTokenization(target: ImageTokenizationTarget): ImageTokenization | undefined {
	const raw = resolveCascadeCatalogAxis(resolveTarget(target), "imageTokenization");
	if (!isRecord(raw) || typeof raw.regime !== "string") return undefined;
	if (raw.regime === "fixed" && typeof raw.tokens === "number") {
		return { regime: "fixed", tokens: raw.tokens };
	}
	return undefined;
}

export function resolveImageMaxEdge(target: ImageTokenizationTarget): number | undefined {
	const maxEdge = resolveCascade(resolveTarget(target)).wire.imageMaxEdge;
	return typeof maxEdge === "number" && maxEdge > 0 ? maxEdge : undefined;
}

export function resolveSnapcompactVariant(target: ImageTokenizationTarget): string | undefined {
	const variant = resolveImageAxes(target).snapcompactVariant;
	return typeof variant === "string" ? variant : undefined;
}

export function resolveSnapcompactDenseMaxFrameSize(target: ImageTokenizationTarget): number | undefined {
	const size = resolveImageAxes(target).snapcompactDenseMaxFrameSize;
	return typeof size === "number" && size > 0 ? size : undefined;
}

export function resolveSnapcompactFrameSize(target: ImageTokenizationTarget): number | undefined {
	const size = resolveImageAxes(target).snapcompactFrameSize;
	return typeof size === "number" && size > 0 ? size : undefined;
}

export function fitLongEdge(size: ImageSize, maxEdge: number): ImageSize {
	const longest = Math.max(size.width, size.height);
	if (longest <= maxEdge) return size;
	const scale = maxEdge / longest;
	return {
		width: Math.max(1, Math.round(size.width * scale)),
		height: Math.max(1, Math.round(size.height * scale)),
	};
}

const GRID_PATCH_PX = 32;
const TILE_PATCH_PX = 28;

function gridPatchCount({ width, height }: ImageSize): number {
	return Math.ceil(width / GRID_PATCH_PX) * Math.ceil(height / GRID_PATCH_PX);
}

function gridLevel(rule: GridPatchTokenization, detail: ImageDetail | undefined): "low" | "high" | "original" {
	return detail === "low" || detail === "high" || detail === "original" ? detail : rule.auto;
}

function gridResize(size: ImageSize, sizing: PatchSizing): ImageSize {
	const fitted = fitLongEdge(size, sizing.maxEdge);
	const budget = sizing.patchBudget;
	if (budget === undefined || gridPatchCount(fitted) <= budget) return fitted;
	const { width, height } = fitted;
	const shrink = Math.sqrt((GRID_PATCH_PX * GRID_PATCH_PX * budget) / (width * height));
	const scaledW = (width * shrink) / GRID_PATCH_PX;
	const scaledH = (height * shrink) / GRID_PATCH_PX;
	const adjusted = shrink * Math.min(Math.floor(scaledW) / scaledW, Math.floor(scaledH) / scaledH);
	return { width: Math.floor(width * adjusted), height: Math.floor(height * adjusted) };
}

function gridPatches(size: ImageSize, sizing: PatchSizing): number {
	const resized = gridResize(size, sizing);
	const budget = sizing.patchBudget;
	if (budget === undefined) return gridPatchCount(resized);
	if (resized.width <= 0 || resized.height <= 0) return budget;
	return Math.min(budget, gridPatchCount(resized));
}

function roundTiesToEven(value: number): number {
	const floor = Math.floor(value);
	if (value - floor !== 0.5) return Math.round(value);
	return floor % 2 === 0 ? floor : floor + 1;
}

function tilePatches(edge: number): number {
	return Math.ceil(edge / TILE_PATCH_PX);
}

function tileResize(size: ImageSize, maxEdge: number, maxTokens: number): ImageSize {
	const long = Math.max(size.width, size.height);
	const shortSide = Math.min(size.width, size.height);
	const aspect = long / shortSide;
	const fits = (l: number, s: number) =>
		tilePatches(l) * TILE_PATCH_PX <= maxEdge &&
		tilePatches(s) * TILE_PATCH_PX <= maxEdge &&
		tilePatches(l) * tilePatches(s) <= maxTokens;
	const short = (l: number) => Math.max(roundTiesToEven(l / aspect), 1);
	if (fits(long, shortSide)) return size;
	let lo = 1;
	let hi = long;
	while (lo + 1 < hi) {
		const mid = Math.floor((lo + hi) / 2);
		if (fits(mid, short(mid))) lo = mid;
		else hi = mid;
	}
	return size.width >= size.height ? { width: lo, height: short(lo) } : { width: short(lo), height: lo };
}

function downsampledGridTokens({ width, height }: ImageSize, rule: DownsampledPatchTokenization): number {
	const rows = Math.ceil(Math.ceil(height / rule.patchSize) / rule.downsample);
	const cols = Math.ceil(Math.ceil(width / rule.patchSize) / rule.downsample);
	return rows * (cols + 1) + 2;
}

function downsampledResize(size: ImageSize, rule: DownsampledPatchTokenization): ImageSize {
	const { patchSize, downsample, maxTokens, minPixels } = rule;
	const cell = patchSize * downsample;
	let { width, height } = size;
	if (width * height < minPixels) {
		const scale = Math.sqrt(minPixels / (width * height));
		width = Math.trunc(width * scale);
		height = Math.trunc(height * scale);
	}
	if (downsampledGridTokens({ width, height }, rule) <= maxTokens) return { width, height };
	const aspect = height / width;
	const maxCols = Math.sqrt((maxTokens - 2) / aspect + 0.25) - 0.5;
	const maxRows = maxCols * aspect;
	if (maxCols < 1) return { width: cell, height: Math.floor((maxTokens - 2) / 2) * cell };
	if (maxRows < 1) return { width: (maxTokens - 3) * cell, height: cell };
	const beta = Math.min((Math.floor(maxCols) * cell) / width, (Math.floor(maxRows) * cell) / height);
	return {
		width: Math.floor((width * beta) / patchSize) * patchSize,
		height: Math.floor((height * beta) / patchSize) * patchSize,
	};
}

export function imageTokens(rule: ImageTokenization, size: ImageSize, detail?: ImageDetail): number {
	switch (rule.regime) {
		case "fixed":
			return rule.tokens;
		case "grid-patch":
			return Math.ceil(gridPatches(size, rule[gridLevel(rule, detail)]) * rule.multiplier);
		case "tile-patch": {
			const { width, height } = tileResize(size, rule.maxEdge, rule.maxTokens);
			return tilePatches(width) * tilePatches(height);
		}
		case "downsampled-patch":
			return downsampledGridTokens(downsampledResize(size, rule), rule);
	}
}

export function deliveredImageSize(
	rule: ImageTokenization,
	size: ImageSize,
	detail?: ImageDetail,
): ImageSize | undefined {
	switch (rule.regime) {
		case "fixed":
			return undefined;
		case "grid-patch": {
			const { width, height } = gridResize(size, rule[gridLevel(rule, detail)]);
			return { width: Math.max(1, width), height: Math.max(1, height) };
		}
		case "tile-patch":
			return tileResize(size, rule.maxEdge, rule.maxTokens);
		case "downsampled-patch":
			return downsampledResize(size, rule);
	}
}
