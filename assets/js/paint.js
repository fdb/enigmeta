// Classic MacPaint on every card.
// Tools: browse, marquee & lasso (with HTML-in-Canvas to cut and move parts of the page),
// pencil, paintbrush, eraser, line, airbrush, rectangle, rounded rectangle, paint bucket, oval, text.
// Drawings are kept in this browser, per card.

import { load, reducedMotion, save } from "./state.js";

const PX = 2; // 1 MacPaint pixel = 2 CSS pixels
const MAX_HEIGHT = 6000;
const MAX_UNDO = 15;
const key = "paint:" + location.pathname;

export const PATTERNS = [
	{ name: "Black", rows: [0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff] },
	{ name: "Dark dither", rows: [0xee, 0xff, 0xbb, 0xff, 0xee, 0xff, 0xbb, 0xff] },
	{ name: "50% grey", rows: [0xaa, 0x55, 0xaa, 0x55, 0xaa, 0x55, 0xaa, 0x55] },
	{ name: "Light dither", rows: [0x88, 0x22, 0x88, 0x22, 0x88, 0x22, 0x88, 0x22] },
	{ name: "Horizontal", rows: [0xff, 0x00, 0x00, 0x00, 0xff, 0x00, 0x00, 0x00] },
	{ name: "Vertical", rows: [0x88, 0x88, 0x88, 0x88, 0x88, 0x88, 0x88, 0x88] },
	{ name: "Diagonal", rows: [0x11, 0x22, 0x44, 0x88, 0x11, 0x22, 0x44, 0x88] },
	{ name: "Crosshatch", rows: [0xff, 0x88, 0x88, 0x88, 0xff, 0x88, 0x88, 0x88] },
	{ name: "Bricks", rows: [0xff, 0x80, 0x80, 0x80, 0xff, 0x08, 0x08, 0x08] },
	{ name: "Dots", rows: [0x80, 0x00, 0x00, 0x00, 0x08, 0x00, 0x00, 0x00] },
	{ name: "Chevron", rows: [0x81, 0x42, 0x24, 0x18, 0x81, 0x42, 0x24, 0x18] },
	{ name: "White", rows: [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00] },
];

const WHITE_PATTERN = PATTERNS.length - 1;
const supportsHtmlInCanvas =
	typeof CanvasRenderingContext2D !== "undefined" && "drawElementImage" in CanvasRenderingContext2D.prototype;

let canvas, ctx, preview, pctx, card, cutoutsLayer;
let hicCanvas, hicCtx, hicClone, hicReady = false;
let currentTool = "browse";
let brushSize = 2;
let patternIndex = 0;
let filledShapes = true;

let drawing = false;
let startPt = null;
let lastPt = null;
let lassoPts = null;
let selection = null;
let dragSel = null;
let antTimer = null;
let antOffset = 0;
let textInput = null;
const undoStack = [];

const patternTiles = PATTERNS.map((_, i) => makePatternTile(i));

export function makePatternTile(index) {
	const tile = document.createElement("canvas");
	tile.width = 8 * PX;
	tile.height = 8 * PX;
	const tctx = tile.getContext("2d");
	const rows = PATTERNS[index].rows;
	tctx.fillStyle = "#fff";
	tctx.fillRect(0, 0, tile.width, tile.height);
	tctx.fillStyle = "#000";
	for (let y = 0; y < 8; y++) {
		const row = rows[y];
		for (let x = 0; x < 8; x++) {
			if (row & (0x80 >> x)) tctx.fillRect(x * PX, y * PX, PX, PX);
		}
	}
	return tile;
}

function patternBit(index, x, y) {
	const bx = ((Math.floor(x / PX) % 8) + 8) % 8;
	const by = ((Math.floor(y / PX) % 8) + 8) % 8;
	return Boolean(PATTERNS[index].rows[by] & (0x80 >> bx));
}

function snap(v) {
	return Math.floor(v / PX) * PX;
}

function ensure() {
	if (canvas) return;
	card = document.querySelector("[data-card]");
	if (!card) return;
	const w = Math.ceil(card.clientWidth);
	const h = Math.ceil(Math.min(card.clientHeight, MAX_HEIGHT));

	cutoutsLayer = document.createElement("div");
	cutoutsLayer.className = "cutouts";
	card.append(cutoutsLayer);

	canvas = document.createElement("canvas");
	canvas.className = "paint";
	canvas.setAttribute("aria-hidden", "true");
	canvas.width = w;
	canvas.height = h;
	canvas.style.width = w + "px";
	canvas.style.height = h + "px";
	card.append(canvas);
	ctx = canvas.getContext("2d", { willReadFrequently: true });
	ctx.imageSmoothingEnabled = false;

	preview = document.createElement("canvas");
	preview.className = "paint-preview";
	preview.setAttribute("aria-hidden", "true");
	preview.width = w;
	preview.height = h;
	preview.style.width = w + "px";
	preview.style.height = h + "px";
	card.append(preview);
	pctx = preview.getContext("2d");
	pctx.imageSmoothingEnabled = false;

	canvas.addEventListener("pointerdown", onPointerDown);
	canvas.addEventListener("pointermove", onPointerMove);
	canvas.addEventListener("pointerup", onPointerUp);
	canvas.addEventListener("pointercancel", onPointerUp);
}

// Clone the card's live HTML (excluding paint canvases & scripts) for both
// HTML-in-Canvas snapshots and live, text-selectable moved/duplicated cutouts.
function cloneCardContent(filterRect = null) {
	const clone = document.createElement("div");
	clone.className = card.className + " cutout-inner";
	clone.style.width = canvas.width + "px";
	clone.style.minHeight = canvas.height + "px";
	for (const child of card.children) {
		if (
			child === canvas ||
			child === preview ||
			child.classList.contains("paint-text-input") ||
			child.tagName === "SCRIPT"
		) {
			continue;
		}
		if (child === cutoutsLayer && filterRect) {
			const sub = document.createElement("div");
			sub.className = "cutouts";
			for (const item of cutoutsLayer.children) {
				const lx = parseFloat(item.style.left) || 0;
				const ly = parseFloat(item.style.top) || 0;
				const lw = parseFloat(item.style.width) || 0;
				const lh = parseFloat(item.style.height) || 0;
				const overlaps =
					lx < filterRect.x + filterRect.w &&
					lx + lw > filterRect.x &&
					ly < filterRect.y + filterRect.h &&
					ly + lh > filterRect.y;
				if (overlaps) sub.append(item.cloneNode(true));
			}
			if (sub.children.length) clone.append(sub);
			continue;
		}
		clone.append(child.cloneNode(true));
	}
	for (const el of clone.querySelectorAll("[id]")) el.removeAttribute("id");
	for (const s of clone.querySelectorAll("script")) s.remove();
	return clone;
}

// HTML-in-Canvas: keep a hidden drawable mirror of the card behind `.card`
// so marquee & lasso selections can cut and drag real rendered pixels.
function ensureHicCapture() {
	if (!supportsHtmlInCanvas || !card || !canvas) return;
	if (hicCanvas) return;
	const host = card.parentElement;
	if (!host) return;

	hicCanvas = document.createElement("canvas");
	hicCanvas.className = "hic-capture";
	hicCanvas.setAttribute("content", "drawable");
	hicCanvas.setAttribute("layoutsubtree", "");
	hicCanvas.setAttribute("aria-hidden", "true");
	hicCanvas.width = canvas.width;
	hicCanvas.height = canvas.height;
	hicCanvas.style.width = canvas.width + "px";
	hicCanvas.style.height = canvas.height + "px";
	host.insertBefore(hicCanvas, card);

	hicCtx = hicCanvas.getContext("2d");
	hicCanvas.addEventListener("paint", () => {
		if (!hicCtx || !hicClone) return;
		hicCtx.clearRect(0, 0, hicCanvas.width, hicCanvas.height);
		try {
			hicCtx.drawElementImage(hicClone, 0, 0, hicCanvas.width, hicCanvas.height);
			hicReady = true;
		} catch {}
	});
	refreshHicCapture();
}

function refreshHicCapture() {
	if (!hicCanvas || !card || !canvas) return;
	if (hicClone) hicClone.remove();
	hicClone = cloneCardContent();
	hicClone.classList.remove("cutout-inner");
	hicClone.setAttribute("drawable", "");
	hicClone.style.position = "relative";
	hicClone.style.margin = "0";
	hicCanvas.append(hicClone);
	try {
		if (typeof hicCanvas.requestPaint === "function") hicCanvas.requestPaint();
	} catch {}
}

function point(e) {
	const box = canvas.getBoundingClientRect();
	return {
		x: Math.max(0, Math.min(canvas.width, Math.round(e.clientX - box.left))),
		y: Math.max(0, Math.min(canvas.height, Math.round(e.clientY - box.top))),
	};
}

function pushUndo() {
	if (!ctx) return;
	const snapCanvas = document.createElement("canvas");
	snapCanvas.width = canvas.width;
	snapCanvas.height = canvas.height;
	snapCanvas.getContext("2d").drawImage(canvas, 0, 0);
	undoStack.push({ canvas: snapCanvas, cutouts: cutoutsLayer ? cutoutsLayer.innerHTML : "" });
	if (undoStack.length > MAX_UNDO) undoStack.shift();
}

function persist() {
	if (!canvas) return;
	try {
		if (!save(key, canvas.toDataURL("image/png"))) save(key, null);
	} catch {
		save(key, null);
	}
}

// ----- 1-bit pixel drawing primitives -----

function fillPatternRect(targetCtx, x, y, w, h, patIdx) {
	targetCtx.fillStyle = targetCtx.createPattern(patternTiles[patIdx], "repeat");
	targetCtx.fillRect(x, y, w, h);
}

function plotDab(targetCtx, cx, cy, size, patIdx) {
	const r = Math.max(1, size) * PX;
	const sx = snap(cx - r / 2);
	const sy = snap(cy - r / 2);
	const rad = r / 2;
	const r2 = rad * rad;
	for (let y = sy; y < sy + r; y += PX) {
		for (let x = sx; x < sx + r; x += PX) {
			if (size >= 4) {
				const dx = x + PX / 2 - cx;
				const dy = y + PX / 2 - cy;
				if (dx * dx + dy * dy > r2) continue;
			}
			targetCtx.fillStyle = patternBit(patIdx, x, y) ? "#000" : "#fff";
			targetCtx.fillRect(x, y, PX, PX);
		}
	}
}

function drawLine(targetCtx, x0, y0, x1, y1, size, patIdx, isPencil = false) {
	const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
	for (let i = 0; i <= steps; i += PX) {
		const t = Math.min(1, i / steps);
		const x = snap(x0 + (x1 - x0) * t);
		const y = snap(y0 + (y1 - y0) * t);
		if (isPencil) {
			targetCtx.fillStyle = patIdx === WHITE_PATTERN ? "#fff" : "#000";
			targetCtx.fillRect(x, y, PX, PX);
		} else {
			plotDab(targetCtx, x, y, size, patIdx);
		}
	}
}

function sprayDab(targetCtx, cx, cy, size, patIdx) {
	const radius = (5 + size * 3) * PX;
	const count = 4 + size * 2;
	const isWhite = patIdx === WHITE_PATTERN;
	for (let n = 0; n < count; n++) {
		const r = Math.sqrt(Math.random()) * radius;
		const a = Math.random() * Math.PI * 2;
		const x = snap(cx + Math.cos(a) * r);
		const y = snap(cy + Math.sin(a) * r);
		if (isWhite) {
			targetCtx.fillStyle = "#fff";
			targetCtx.fillRect(x, y, PX, PX);
		} else if (patternBit(patIdx, x, y)) {
			targetCtx.fillStyle = "#000";
			targetCtx.fillRect(x, y, PX, PX);
		}
	}
}

function eraseDab(targetCtx, cx, cy, size) {
	const side = (4 + size * 2) * PX;
	targetCtx.clearRect(snap(cx - side / 2), snap(cy - side / 2), side, side);
}

function constrainPoint(a, b, tool, shift) {
	if (!shift) return b;
	const dx = b.x - a.x;
	const dy = b.y - a.y;
	if (tool === "line") {
		const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
		const dist = Math.hypot(dx, dy);
		return { x: Math.round(a.x + Math.cos(angle) * dist), y: Math.round(a.y + Math.sin(angle) * dist) };
	}
	const s = Math.max(Math.abs(dx), Math.abs(dy));
	return { x: a.x + Math.sign(dx || 1) * s, y: a.y + Math.sign(dy || 1) * s };
}

function drawShape(targetCtx, tool, a, b, size, patIdx, filled) {
	const strokeW = Math.max(1, size) * PX;
	if (tool === "line") {
		drawLine(targetCtx, a.x, a.y, b.x, b.y, size, patIdx, false);
		return;
	}
	const x = snap(Math.min(a.x, b.x));
	const y = snap(Math.min(a.y, b.y));
	const w = Math.max(PX, snap(Math.abs(b.x - a.x)));
	const h = Math.max(PX, snap(Math.abs(b.y - a.y)));

	targetCtx.save();
	targetCtx.beginPath();
	if (tool === "rect") {
		targetCtx.rect(x, y, w, h);
	} else if (tool === "roundrect") {
		const r = Math.min(18, w / 3, h / 3);
		targetCtx.roundRect(x, y, w, h, r);
	} else if (tool === "oval") {
		targetCtx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
	}
	if (filled) {
		targetCtx.fillStyle = targetCtx.createPattern(patternTiles[patIdx], "repeat");
		targetCtx.fill();
	}
	targetCtx.strokeStyle = "#000";
	targetCtx.lineWidth = strokeW;
	targetCtx.stroke();
	targetCtx.restore();
}

function floodFill(startX, startY, patIdx) {
	const w = canvas.width;
	const h = canvas.height;
	const sx = Math.max(0, Math.min(w - 1, Math.floor(startX)));
	const sy = Math.max(0, Math.min(h - 1, Math.floor(startY)));
	const img = ctx.getImageData(0, 0, w, h);
	const out = img.data;

	// When HTML-in-Canvas is ready, composite the live page + paint layer as the
	// boundary reference so the bucket fills inside letters, buttons, and frames.
	let ref = out;
	let tol = 0;
	if (hicReady && hicCanvas) {
		const comp = document.createElement("canvas");
		comp.width = w;
		comp.height = h;
		const cctx = comp.getContext("2d", { willReadFrequently: true });
		cctx.drawImage(hicCanvas, 0, 0);
		cctx.drawImage(canvas, 0, 0);
		ref = cctx.getImageData(0, 0, w, h).data;
		tol = 28;
	}

	const i0 = (sy * w + sx) * 4;
	const tr = ref[i0], tg = ref[i0 + 1], tb = ref[i0 + 2], ta = ref[i0 + 3];

	const visited = new Uint8Array(w * h);
	const match = (idx) => {
		if (visited[idx]) return false;
		const p = idx * 4;
		if (!tol) return ref[p] === tr && ref[p + 1] === tg && ref[p + 2] === tb && ref[p + 3] === ta;
		return (
			Math.abs(ref[p] - tr) <= tol &&
			Math.abs(ref[p + 1] - tg) <= tol &&
			Math.abs(ref[p + 2] - tb) <= tol &&
			Math.abs(ref[p + 3] - ta) <= tol
		);
	};

	const stack = [[sx, sy]];
	while (stack.length) {
		let [x, y] = stack.pop();
		while (x >= 0 && match(y * w + x)) x--;
		x++;
		let spanUp = false;
		let spanDown = false;
		while (x < w && match(y * w + x)) {
			const idx = y * w + x;
			visited[idx] = 1;
			const p = idx * 4;
			const ink = patternBit(patIdx, x, y);
			const c = ink ? 0 : 255;
			out[p] = c;
			out[p + 1] = c;
			out[p + 2] = c;
			out[p + 3] = 255;

			if (y > 0) {
				const up = match((y - 1) * w + x);
				if (!spanUp && up) {
					stack.push([x, y - 1]);
					spanUp = true;
				} else if (spanUp && !up) {
					spanUp = false;
				}
			}
			if (y < h - 1) {
				const down = match((y + 1) * w + x);
				if (!spanDown && down) {
					stack.push([x, y + 1]);
					spanDown = true;
				} else if (spanDown && !down) {
					spanDown = false;
				}
			}
			x++;
		}
	}
	ctx.putImageData(img, 0, 0);
}

// ----- Selection (Marquee & Lasso) + HTML-in-Canvas -----

function pointInSelection(pt) {
	if (!selection) return false;
	return (
		pt.x >= selection.x &&
		pt.x <= selection.x + selection.w &&
		pt.y >= selection.y &&
		pt.y <= selection.y + selection.h
	);
}

function polygonClip(polygon, ox, oy) {
	return `polygon(${polygon.map((p) => `${p.x - ox}px ${p.y - oy}px`).join(", ")})`;
}

function makeLiveCutoutNode(sel) {
	const wrap = document.createElement("div");
	wrap.className = "cutout-dom";
	wrap.style.left = sel.x + "px";
	wrap.style.top = sel.y + "px";
	wrap.style.width = sel.w + "px";
	wrap.style.height = sel.h + "px";
	if (sel.polygon) wrap.style.clipPath = polygonClip(sel.polygon, sel.origX, sel.origY);
	const inner = sel.domSource.cloneNode(true);
	inner.style.left = -sel.origX + "px";
	inner.style.top = -sel.origY + "px";
	wrap.append(inner);
	return wrap;
}

function stampLiveCutout(sel) {
	cutoutsLayer.append(makeLiveCutoutNode(sel));
	if (sel.paintCanvas) ctx.drawImage(sel.paintCanvas, sel.x, sel.y);
}

function liftSelection(rect, polygon) {
	const x = Math.max(0, Math.min(canvas.width - 1, Math.floor(rect.x)));
	const y = Math.max(0, Math.min(canvas.height - 1, Math.floor(rect.y)));
	const w = Math.max(1, Math.min(canvas.width - x, Math.ceil(rect.w)));
	const h = Math.max(1, Math.min(canvas.height - y, Math.ceil(rect.h)));
	if (w < 6 || h < 6) return;

	pushUndo();

	// Snapshot the live DOM before punching the white cutout hole so moved &
	// duplicated pieces stay real, text-selectable, clickable HTML.
	const domSource = cloneCardContent({ x, y, w, h });

	// Lift any paint strokes inside the selection and clear them from `.paint`.
	const paintSlice = document.createElement("canvas");
	paintSlice.width = w;
	paintSlice.height = h;
	const psctx = paintSlice.getContext("2d");
	psctx.imageSmoothingEnabled = false;
	if (polygon) {
		psctx.save();
		psctx.beginPath();
		polygon.forEach((p, i) => (i ? psctx.lineTo(p.x - x, p.y - y) : psctx.moveTo(p.x - x, p.y - y)));
		psctx.closePath();
		psctx.clip();
	}
	psctx.drawImage(canvas, x, y, w, h, 0, 0, w, h);
	if (polygon) psctx.restore();

	ctx.save();
	if (polygon) {
		ctx.beginPath();
		polygon.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
		ctx.closePath();
		ctx.clip();
		ctx.clearRect(x, y, w, h);
	} else {
		ctx.clearRect(x, y, w, h);
	}
	ctx.restore();

	// Build floating preview bitmap via HTML-in-Canvas when available.
	let previewSlice = null;
	if (hicReady) {
		previewSlice = document.createElement("canvas");
		previewSlice.width = w;
		previewSlice.height = h;
		const sctx = previewSlice.getContext("2d");
		sctx.imageSmoothingEnabled = false;
		if (polygon) {
			sctx.save();
			sctx.beginPath();
			polygon.forEach((p, i) => (i ? sctx.lineTo(p.x - x, p.y - y) : sctx.moveTo(p.x - x, p.y - y)));
			sctx.closePath();
			sctx.clip();
		}
		sctx.drawImage(hicCanvas, x, y, w, h, 0, 0, w, h);
		sctx.drawImage(paintSlice, 0, 0);
		if (polygon) sctx.restore();
	}

	// Punch a crisp white hole over the cut-out area (blocks ghost text selection).
	const hole = document.createElement("div");
	hole.className = "cutout-hole";
	hole.style.left = x + "px";
	hole.style.top = y + "px";
	hole.style.width = w + "px";
	hole.style.height = h + "px";
	if (polygon) hole.style.clipPath = polygonClip(polygon, x, y);
	cutoutsLayer.append(hole);

	selection = {
		previewCanvas: previewSlice,
		paintCanvas: paintSlice,
		domSource,
		liveNode: null,
		x,
		y,
		w,
		h,
		origX: x,
		origY: y,
		polygon,
	};

	// Without HTML-in-Canvas, drag the live clipped DOM cutout directly.
	if (!previewSlice) {
		selection.liveNode = makeLiveCutoutNode(selection);
		cutoutsLayer.append(selection.liveNode);
	}

	startAntsAnimation();
	renderPreview();
}

export function commitSelection() {
	if (!selection) return;
	if (selection.liveNode) {
		if (selection.paintCanvas) ctx.drawImage(selection.paintCanvas, selection.x, selection.y);
	} else {
		stampLiveCutout(selection);
	}
	persist();
	selection = null;
	dragSel = null;
	document.documentElement.removeAttribute("data-tool-drag");
	stopAntsAnimation();
	if (pctx) pctx.clearRect(0, 0, preview.width, preview.height);
	refreshHicCapture();
}

export function deleteSelection() {
	if (!selection) return false;
	if (selection.liveNode) selection.liveNode.remove();
	persist();
	selection = null;
	dragSel = null;
	document.documentElement.removeAttribute("data-tool-drag");
	stopAntsAnimation();
	if (pctx) pctx.clearRect(0, 0, preview.width, preview.height);
	refreshHicCapture();
	return true;
}

export function nudgeSelection(dx, dy) {
	if (!selection) return false;
	moveSelectionBy(dx, dy);
	renderPreview();
	return true;
}

function moveSelectionBy(dx, dy) {
	selection.x += dx;
	selection.y += dy;
	if (selection.liveNode) {
		selection.liveNode.style.left = selection.x + "px";
		selection.liveNode.style.top = selection.y + "px";
	}
}

function drawMarchingPath(drawFn) {
	pctx.save();
	pctx.lineWidth = 1;
	pctx.strokeStyle = "#fff";
	pctx.setLineDash([]);
	drawFn();
	pctx.stroke();
	pctx.strokeStyle = "#000";
	pctx.setLineDash([4, 4]);
	pctx.lineDashOffset = -antOffset;
	drawFn();
	pctx.stroke();
	pctx.restore();
}

function renderPreview() {
	if (!pctx) return;
	pctx.clearRect(0, 0, preview.width, preview.height);

	if (selection) {
		if (selection.previewCanvas) {
			pctx.drawImage(selection.previewCanvas, selection.x, selection.y);
		} else if (selection.paintCanvas) {
			pctx.drawImage(selection.paintCanvas, selection.x, selection.y);
		}
		const dx = selection.x - selection.origX;
		const dy = selection.y - selection.origY;
		drawMarchingPath(() => {
			pctx.beginPath();
			if (selection.polygon) {
				selection.polygon.forEach((p, i) => (i ? pctx.lineTo(p.x + dx, p.y + dy) : pctx.moveTo(p.x + dx, p.y + dy)));
				pctx.closePath();
			} else {
				pctx.rect(selection.x + 0.5, selection.y + 0.5, selection.w - 1, selection.h - 1);
			}
		});
	}
}

function startAntsAnimation() {
	if (antTimer || reducedMotion) return;
	antTimer = setInterval(() => {
		antOffset = (antOffset + 1) % 8;
		renderPreview();
	}, 90);
}

function stopAntsAnimation() {
	if (!antTimer) return;
	clearInterval(antTimer);
	antTimer = null;
}

// ----- Text tool -----

function openTextInput(pt) {
	commitTextInput();
	const input = document.createElement("input");
	input.type = "text";
	input.className = "paint-text-input";
	const fontSize = 18 + brushSize * 5;
	input.style.left = pt.x + "px";
	input.style.top = Math.max(0, pt.y - fontSize) + "px";
	input.style.fontSize = fontSize + "px";
	input.dataset.x = pt.x;
	input.dataset.y = pt.y;
	input.dataset.size = fontSize;
	card.append(input);
	textInput = input;
	input.focus();

	input.addEventListener("keydown", (e) => {
		if (e.key === "Enter") {
			e.preventDefault();
			commitTextInput();
		} else if (e.key === "Escape") {
			e.preventDefault();
			input.remove();
			textInput = null;
		}
	});
	input.addEventListener("blur", () => commitTextInput());
}

function commitTextInput() {
	if (!textInput) return;
	const input = textInput;
	textInput = null;
	const text = input.value;
	const x = Number(input.dataset.x);
	const y = Number(input.dataset.y);
	const fontSize = Number(input.dataset.size);
	input.remove();
	if (!text.trim()) return;

	pushUndo();
	ctx.save();
	ctx.font = `${fontSize}px "Jersey 15", "Chicago", sans-serif`;
	ctx.textBaseline = "alphabetic";
	ctx.fillStyle = patternIndex === WHITE_PATTERN ? "#fff" : "#000";
	ctx.fillText(text, x, y);
	ctx.restore();
	persist();
}

// ----- Pointer events -----

function onPointerDown(e) {
	if (e.button !== 0 && e.pointerType === "mouse") return;
	const pt = point(e);

	if (currentTool === "text") {
		openTextInput(pt);
		return;
	}
	e.preventDefault();
	commitTextInput();

	if (currentTool === "bucket") {
		commitSelection();
		pushUndo();
		floodFill(pt.x, pt.y, patternIndex);
		persist();
		return;
	}

	if (currentTool === "marquee" || currentTool === "lasso") {
		ensureHicCapture();
		if (selection && pointInSelection(pt)) {
			// Option/Alt-drag stamps a live, selectable duplicate in place, just like MacPaint.
			if (e.altKey) {
				stampLiveCutout(selection);
				persist();
				refreshHicCapture();
			}
			dragSel = { last: pt };
			try {
				canvas.setPointerCapture(e.pointerId);
			} catch {}
			return;
		}
		commitSelection();
		drawing = true;
		startPt = pt;
		lastPt = pt;
		lassoPts = currentTool === "lasso" ? [pt] : null;
		try {
			canvas.setPointerCapture(e.pointerId);
		} catch {}
		return;
	}

	commitSelection();
	drawing = true;
	startPt = pt;
	lastPt = pt;
	try {
		canvas.setPointerCapture(e.pointerId);
	} catch {}

	if (currentTool === "pencil" || currentTool === "brush" || currentTool === "spray" || currentTool === "eraser") {
		pushUndo();
		applyStroke(pt, pt);
	}
}

function applyStroke(a, b) {
	if (currentTool === "pencil") drawLine(ctx, a.x, a.y, b.x, b.y, 1, patternIndex, true);
	else if (currentTool === "brush") drawLine(ctx, a.x, a.y, b.x, b.y, brushSize, patternIndex, false);
	else if (currentTool === "eraser") {
		const steps = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y), 1);
		for (let i = 0; i <= steps; i += PX) {
			const t = Math.min(1, i / steps);
			eraseDab(ctx, a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, brushSize);
		}
	} else if (currentTool === "spray") {
		const steps = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y), 1);
		for (let i = 0; i <= steps; i += PX * 3) {
			const t = Math.min(1, i / steps);
			sprayDab(ctx, a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, brushSize, patternIndex);
		}
	}
}

function onPointerMove(e) {
	const pt = point(e);

	if (dragSel && selection) {
		moveSelectionBy(pt.x - dragSel.last.x, pt.y - dragSel.last.y);
		dragSel.last = pt;
		renderPreview();
		return;
	}

	if (!drawing) {
		if (selection && pointInSelection(pt)) document.documentElement.dataset.toolDrag = "move";
		else document.documentElement.removeAttribute("data-tool-drag");
		return;
	}

	if (currentTool === "pencil" || currentTool === "brush" || currentTool === "spray" || currentTool === "eraser") {
		applyStroke(lastPt, pt);
		lastPt = pt;
		return;
	}

	if (currentTool === "line" || currentTool === "rect" || currentTool === "roundrect" || currentTool === "oval") {
		const end = constrainPoint(startPt, pt, currentTool, e.shiftKey);
		lastPt = end;
		pctx.clearRect(0, 0, preview.width, preview.height);
		drawShape(pctx, currentTool, startPt, end, brushSize, patternIndex, filledShapes);
		return;
	}

	if (currentTool === "marquee") {
		lastPt = pt;
		pctx.clearRect(0, 0, preview.width, preview.height);
		const x = Math.min(startPt.x, pt.x);
		const y = Math.min(startPt.y, pt.y);
		const w = Math.abs(pt.x - startPt.x);
		const h = Math.abs(pt.y - startPt.y);
		drawMarchingPath(() => {
			pctx.beginPath();
			pctx.rect(x + 0.5, y + 0.5, w, h);
		});
		return;
	}

	if (currentTool === "lasso" && lassoPts) {
		if (Math.hypot(pt.x - lastPt.x, pt.y - lastPt.y) >= 3) {
			lassoPts.push(pt);
			lastPt = pt;
		}
		pctx.clearRect(0, 0, preview.width, preview.height);
		drawMarchingPath(() => {
			pctx.beginPath();
			lassoPts.forEach((p, i) => (i ? pctx.lineTo(p.x, p.y) : pctx.moveTo(p.x, p.y)));
		});
	}
}

function onPointerUp(e) {
	if (dragSel) {
		dragSel = null;
		return;
	}
	if (!drawing) return;
	drawing = false;

	if (currentTool === "pencil" || currentTool === "brush" || currentTool === "spray" || currentTool === "eraser") {
		persist();
		return;
	}

	if (currentTool === "line" || currentTool === "rect" || currentTool === "roundrect" || currentTool === "oval") {
		const end = constrainPoint(startPt, point(e), currentTool, e.shiftKey);
		pctx.clearRect(0, 0, preview.width, preview.height);
		pushUndo();
		drawShape(ctx, currentTool, startPt, end, brushSize, patternIndex, filledShapes);
		persist();
		return;
	}

	if (currentTool === "marquee") {
		const pt = point(e);
		pctx.clearRect(0, 0, preview.width, preview.height);
		liftSelection(
			{
				x: Math.min(startPt.x, pt.x),
				y: Math.min(startPt.y, pt.y),
				w: Math.abs(pt.x - startPt.x),
				h: Math.abs(pt.y - startPt.y),
			},
			null,
		);
		return;
	}

	if (currentTool === "lasso" && lassoPts && lassoPts.length > 3) {
		pctx.clearRect(0, 0, preview.width, preview.height);
		let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
		for (const p of lassoPts) {
			if (p.x < minX) minX = p.x;
			if (p.y < minY) minY = p.y;
			if (p.x > maxX) maxX = p.x;
			if (p.y > maxY) maxY = p.y;
		}
		liftSelection({ x: minX, y: minY, w: maxX - minX, h: maxY - minY }, lassoPts);
		lassoPts = null;
	}
}

// ----- Public API -----

export function setTool(tool) {
	commitSelection();
	commitTextInput();
	currentTool = tool;
	if (tool !== "browse") {
		window.getSelection()?.removeAllRanges();
		ensure();
		if (tool === "marquee" || tool === "lasso" || tool === "bucket") ensureHicCapture();
	}
	document.documentElement.dataset.tool = tool;
}

export function setSize(size) {
	brushSize = Number(size) || 2;
}

export function setPattern(index) {
	patternIndex = Math.max(0, Math.min(PATTERNS.length - 1, Number(index) || 0));
}

export function setFilled(filled) {
	filledShapes = Boolean(filled);
	document.documentElement.dataset.fill = filledShapes ? "1" : "0";
}

export function hasSelection() {
	return Boolean(selection);
}

export function undo() {
	if (selection) {
		if (selection.liveNode) selection.liveNode.remove();
		selection = null;
		dragSel = null;
		document.documentElement.removeAttribute("data-tool-drag");
		stopAntsAnimation();
		if (pctx) pctx.clearRect(0, 0, preview.width, preview.height);
	}
	if (!undoStack.length || !ctx) return;
	const prev = undoStack.pop();
	ctx.clearRect(0, 0, canvas.width, canvas.height);
	ctx.drawImage(prev.canvas, 0, 0);
	if (cutoutsLayer) cutoutsLayer.innerHTML = prev.cutouts;
	persist();
	refreshHicCapture();
}

export function erase() {
	commitTextInput();
	if (selection?.liveNode) selection.liveNode.remove();
	selection = null;
	dragSel = null;
	document.documentElement.removeAttribute("data-tool-drag");
	stopAntsAnimation();
	if (pctx) pctx.clearRect(0, 0, preview.width, preview.height);
	if (ctx) {
		pushUndo();
		ctx.clearRect(0, 0, canvas.width, canvas.height);
	}
	if (cutoutsLayer) cutoutsLayer.innerHTML = "";
	refreshHicCapture();
	save(key, null);
}

export function restore() {
	const data = load(key);
	if (!data) return;
	ensure();
	const img = new Image();
	img.onload = () => ctx.drawImage(img, 0, 0);
	img.src = data;
}
