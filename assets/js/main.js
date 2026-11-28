import { cardIndex, load, reducedMotion, save, stack } from "./state.js";
import { startAnts } from "./ants.js";
import {
	PATTERNS,
	commitSelection,
	deleteSelection,
	erase,
	hasSelection,
	makePatternTile,
	nudgeSelection,
	restore,
	setFilled,
	setPattern,
	setSize,
	setTool,
	undo,
} from "./paint.js";

const root = document.documentElement;
const $ = (selector) => document.querySelector(selector);
const typing = (target) => target.closest?.("input, textarea, [contenteditable]");

// ----- Ants -----
const ants = startAnts();
if (load("ants") === "0") ants.setPaused(true);

// ----- Video -----
// iOS refuses autoplay in Low Power Mode; give those videos controls so they can still be started.
for (const video of document.querySelectorAll("video[autoplay]")) {
	video.play()?.catch(() => {
		video.controls = true;
	});
}

// ----- MacPaint Toolbox -----
const toolbox = $("[data-toolbox]");

function selectTool(name) {
	setTool(name);
	for (const btn of document.querySelectorAll(".toolbox [data-tool]")) {
		btn.setAttribute("aria-pressed", String(btn.dataset.tool === name));
	}
}

function selectSize(size) {
	setSize(size);
	for (const btn of document.querySelectorAll("[data-size]")) {
		btn.setAttribute("aria-pressed", String(btn.dataset.size === String(size)));
	}
}

let filled = true;
function toggleFill(next = !filled) {
	filled = Boolean(next);
	setFilled(filled);
	const btn = $("[data-fill-toggle]");
	btn?.setAttribute("aria-pressed", String(filled));
}

function selectPattern(index) {
	setPattern(index);
	for (const btn of document.querySelectorAll("[data-pattern]")) {
		btn.setAttribute("aria-pressed", String(btn.dataset.pattern === String(index)));
	}
}

// Build 1-bit pattern swatches in the toolbox.
const patternHost = $("[data-patterns]");
if (patternHost) {
	PATTERNS.forEach((pat, i) => {
		const btn = document.createElement("button");
		btn.type = "button";
		btn.className = "swatch";
		btn.dataset.pattern = String(i);
		btn.title = pat.name;
		btn.setAttribute("aria-label", pat.name);
		btn.setAttribute("aria-pressed", String(i === 2));
		const tile = makePatternTile(i);
		const swatch = document.createElement("canvas");
		swatch.width = 24;
		swatch.height = 18;
		const sctx = swatch.getContext("2d");
		sctx.fillStyle = sctx.createPattern(tile, "repeat");
		sctx.fillRect(0, 0, swatch.width, swatch.height);
		btn.append(swatch);
		patternHost.append(btn);
	});
}

// Drag & collapse the floating toolbox, remembered across cards.
if (toolbox) {
	const handle = $("[data-toolbox-handle]");
	const toggle = $("[data-toolbox-toggle]");

	const applyPos = (x, y) => {
		const maxX = Math.max(4, innerWidth - toolbox.offsetWidth - 4);
		const maxY = Math.max(4, innerHeight - 24);
		const cx = Math.max(4, Math.min(maxX, x));
		const cy = Math.max(4, Math.min(maxY, y));
		toolbox.style.left = cx + "px";
		toolbox.style.top = cy + "px";
		return [cx, cy];
	};

	// When the window narrows and the toolbox hides, go back to browsing so links work again.
	const toolboxHidden = matchMedia("(max-width: 1279px)");
	toolboxHidden.addEventListener("change", (e) => {
		if (e.matches) selectTool("browse");
	});

	const savedPos = load("toolbox:pos");
	if (savedPos) {
		const [x, y] = savedPos.split(",").map(Number);
		if (Number.isFinite(x) && Number.isFinite(y)) applyPos(x, y);
	}
	if (load("toolbox:collapsed") === "1") {
		toolbox.dataset.collapsed = "";
		toggle?.setAttribute("aria-expanded", "false");
	}

	toggle?.addEventListener("click", (e) => {
		e.stopPropagation();
		const collapsed = toolbox.toggleAttribute("data-collapsed");
		toggle.setAttribute("aria-expanded", String(!collapsed));
		save("toolbox:collapsed", collapsed ? "1" : "0");
	});

	let drag = null;
	handle?.addEventListener("pointerdown", (e) => {
		if (e.target.closest("[data-toolbox-toggle]")) return;
		const box = toolbox.getBoundingClientRect();
		drag = { dx: e.clientX - box.left, dy: e.clientY - box.top };
		try {
			handle.setPointerCapture(e.pointerId);
		} catch {}
	});
	handle?.addEventListener("pointermove", (e) => {
		if (!drag) return;
		applyPos(e.clientX - drag.dx, e.clientY - drag.dy);
	});
	const endDrag = () => {
		if (!drag) return;
		drag = null;
		const box = toolbox.getBoundingClientRect();
		save("toolbox:pos", `${Math.round(box.left)},${Math.round(box.top)}`);
	};
	handle?.addEventListener("pointerup", endDrag);
	handle?.addEventListener("pointercancel", endDrag);
}

const actions = { undo, erase };

document.addEventListener("click", (e) => {
	const action = e.target.closest(".toolbox [data-action]")?.dataset.action;
	if (action) actions[action]?.();
	const pickedTool = e.target.closest(".toolbox [data-tool]")?.dataset.tool;
	if (pickedTool) selectTool(pickedTool);
	const pickedSize = e.target.closest(".toolbox [data-size]")?.dataset.size;
	if (pickedSize) selectSize(pickedSize);
	const pickedPattern = e.target.closest(".toolbox [data-pattern]")?.dataset.pattern;
	if (pickedPattern !== undefined) selectPattern(pickedPattern);
	if (e.target.closest(".toolbox [data-fill-toggle]")) toggleFill();
});

// Classic MacPaint: double-clicking the eraser clears the card.
document.querySelector('[data-tool="eraser"]')?.addEventListener("dblclick", () => erase());

// ----- Keys: selection nudging, undo, Escape, and card flipping -----
document.addEventListener("keydown", (e) => {
	if (typing(e.target)) return;

	if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
		e.preventDefault();
		undo();
		return;
	}
	if (e.key === "Escape") {
		if (hasSelection()) commitSelection();
		else if (root.dataset.tool && root.dataset.tool !== "browse") selectTool("browse");
		return;
	}
	if (hasSelection()) {
		if (e.key === "Backspace" || e.key === "Delete") {
			e.preventDefault();
			deleteSelection();
			return;
		}
		if (e.key === "Enter") {
			e.preventDefault();
			commitSelection();
			return;
		}
		const step = e.shiftKey ? 10 : 2;
		if (e.key === "ArrowLeft") {
			e.preventDefault();
			nudgeSelection(-step, 0);
			return;
		}
		if (e.key === "ArrowRight") {
			e.preventDefault();
			nudgeSelection(step, 0);
			return;
		}
		if (e.key === "ArrowUp") {
			e.preventDefault();
			nudgeSelection(0, -step);
			return;
		}
		if (e.key === "ArrowDown") {
			e.preventDefault();
			nudgeSelection(0, step);
			return;
		}
	}

	if (e.metaKey || e.ctrlKey || e.altKey) return;
	if (cardIndex >= 0 && (e.key === "ArrowRight" || e.key === "ArrowLeft")) {
		const n = stack.length;
		location.href = stack[(cardIndex + (e.key === "ArrowRight" ? 1 : n - 1)) % n][1];
	}
});

// ----- Classic Mac reboot (clicking the window closebox) -----
const HAPPY_MAC_SVG = `<svg viewBox="0 0 24 30" width="48" height="60" shape-rendering="crispEdges" aria-hidden="true">
	<rect x="2" y="1" width="20" height="24" fill="var(--paper)" stroke="var(--ink)" stroke-width="2"/>
	<rect x="4" y="25" width="16" height="4" fill="var(--paper)" stroke="var(--ink)" stroke-width="2"/>
	<rect x="5" y="4" width="14" height="12" fill="var(--paper)" stroke="var(--ink)" stroke-width="1.5"/>
	<rect x="8" y="7" width="2" height="2" fill="var(--ink)"/>
	<rect x="14" y="7" width="2" height="2" fill="var(--ink)"/>
	<rect x="11" y="9" width="2" height="2" fill="var(--ink)"/>
	<rect x="8" y="12" width="1" height="1" fill="var(--ink)"/>
	<rect x="9" y="13" width="6" height="1" fill="var(--ink)"/>
	<rect x="15" y="12" width="1" height="1" fill="var(--ink)"/>
	<rect x="5" y="20" width="3" height="2" fill="var(--ink)"/>
	<rect x="13" y="20" width="6" height="1" fill="var(--ink)"/>
</svg>`;

function playBootChime() {
	if (reducedMotion) return;
	try {
		const AudioCtx = window.AudioContext || window.webkitAudioContext;
		if (!AudioCtx) return;
		const ac = new AudioCtx();
		const osc = ac.createOscillator();
		const gain = ac.createGain();
		osc.type = "triangle";
		osc.frequency.setValueAtTime(739.99, ac.currentTime); // Classic Mac Plus F#5 beep
		gain.gain.setValueAtTime(0.06, ac.currentTime);
		gain.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + 0.32);
		osc.connect(gain);
		gain.connect(ac.destination);
		osc.start();
		osc.stop(ac.currentTime + 0.34);
		osc.onended = () => ac.close();
	} catch {}
}

let rebooting = false;
function reboot() {
	if (rebooting) return;
	rebooting = true;

	const overlay = document.createElement("div");
	overlay.className = "mac-boot";
	overlay.setAttribute("role", "status");
	overlay.setAttribute("aria-live", "polite");
	overlay.innerHTML = `<div class="mac-boot-happy">${HAPPY_MAC_SVG}</div><div class="mac-boot-welcome">${HAPPY_MAC_SVG.replace('width="48" height="60"', 'width="32" height="40"')}<span>Welcome to Enigmeta.</span></div>`;
	document.body.append(overlay);

	const resetPage = () => {
		erase();
		selectTool("browse");
		selectSize(2);
		toggleFill(true);
		selectPattern(2);
		if (toolbox) {
			toolbox.style.left = "";
			toolbox.style.top = "";
			toolbox.removeAttribute("data-collapsed");
			$("[data-toolbox-toggle]")?.setAttribute("aria-expanded", "true");
			save("toolbox:pos", null);
			save("toolbox:collapsed", null);
		}
		window.getSelection()?.removeAllRanges();
	};

	if (reducedMotion) {
		overlay.dataset.phase = "welcome";
		resetPage();
		setTimeout(() => {
			overlay.remove();
			rebooting = false;
		}, 450);
		return;
	}

	// Phase 1: Black CRT reset -> Phase 2: 50% grey + Happy Mac + chime -> Phase 3: Welcome dialog -> Done
	setTimeout(() => {
		overlay.dataset.phase = "happy";
		playBootChime();
		resetPage();
	}, 260);
	setTimeout(() => {
		overlay.dataset.phase = "welcome";
	}, 980);
	setTimeout(() => {
		overlay.remove();
		rebooting = false;
	}, 1820);
}

$("[data-reboot]")?.addEventListener("click", (e) => {
	e.preventDefault();
	reboot();
});

// ----- Initial state -----
selectTool("browse");
selectSize(2);
toggleFill(true);
selectPattern(2);
restore();

// ----- Pictures that fail to load say so -----
document.addEventListener(
	"error",
	(e) => {
		const img = e.target;
		if (!(img instanceof HTMLImageElement) || !img.closest(".prose")) return;
		const note = document.createElement("span");
		note.className = "missing";
		note.textContent = `This picture is missing${img.alt ? ": " + img.alt : "."}`;
		img.replaceWith(note);
	},
	true,
);

const maze = $("[data-maze]");
if (maze) import("./maze.js").then((m) => m.startMaze(maze));
