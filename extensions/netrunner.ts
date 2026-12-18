/**
 * pi-netrunner
 *
 * Netrunner flavor for pi's interactive UI:
 * - rotating Night City loader lines, tool-aware while tools run
 * - decrypt reveal and glitch flashes on the loader text
 * - a choice of seven spinners (saved to <agent-dir>/netrunner.json) and a NetWatch trace meter
 * - run outcome in the footer and a startup banner
 *
 * Colors come from the active pi theme by default, so it blends with any palette.
 * The "neon" colors setting uses the game's yellow and cyan instead; the bundled
 * `netrunner` theme gives the full neon look across all of pi.
 *
 * Command: /netrunner [on | off | spinner [name] | colors [theme|neon] | humanity [on|off]]
 */

import fs from "node:fs";
import path from "node:path";
import type {
	ExtensionAPI,
	ExtensionContext,
	Theme,
	ThemeColor,
	WorkingIndicatorOptions,
} from "@earendil-works/pi-coding-agent";
import { getAgentDir, VERSION } from "@earendil-works/pi-coding-agent";

// Theme roles used for each netrunner color. Yellow and cyan echo the game's logo;
// every theme supplies its own shade of them. "cyan" is resolved per theme (see cyanRole).
type Role = ThemeColor | "cyan";
const PRIMARY: Role = "cyan";
const HIGHLIGHT: Role = "warning";
const ALERT: Role = "error";
const EXTRA: Role = "syntaxKeyword";
const FAINT: Role = "dim";

// Themes have no "cyan" slot, so pick whichever of these is closest to cyan in hue.
const CYAN_CANDIDATES: ThemeColor[] = [
	"borderAccent",
	"accent",
	"thinkingLow",
	"syntaxType",
	"mdLink",
	"mdCode",
	"syntaxVariable",
	"border",
];
const CYAN_HUE = 190;

/** RGB of a theme foreground escape (truecolor or 256-color); undefined for terminal defaults. */
function rgbOf(ansi: string): [number, number, number] | undefined {
	let m = ansi.match(/38;2;(\d+);(\d+);(\d+)/);
	if (m) return [Number(m[1]), Number(m[2]), Number(m[3])];
	m = ansi.match(/38;5;(\d+)/);
	const n = m ? Number(m[1]) : -1;
	if (n >= 232) return [0, 0, 0].map(() => 8 + (n - 232) * 10) as [number, number, number];
	if (n >= 16) {
		const level = [0, 95, 135, 175, 215, 255];
		return [36, 6, 1].map((d) => level[Math.floor((n - 16) / d) % 6]!) as [number, number, number];
	}
	return undefined;
}

function cyanRole(theme: Theme): ThemeColor {
	let best: ThemeColor = "accent";
	let bestDistance = Infinity;
	for (const role of CYAN_CANDIDATES) {
		const rgb = rgbOf(theme.getFgAnsi(role));
		if (!rgb) continue;
		const [r, g, b] = rgb.map((v) => v / 255) as [number, number, number];
		const max = Math.max(r, g, b);
		const delta = max - Math.min(r, g, b);
		if (max === 0 || delta / max < 0.2) continue; // grays have no useful hue
		const sector = max === r ? ((g - b) / delta) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
		const hue = (sector * 60 + 360) % 360;
		const distance = Math.min(Math.abs(hue - CYAN_HUE), 360 - Math.abs(hue - CYAN_HUE));
		if (distance < bestDistance) {
			bestDistance = distance;
			best = role;
		}
	}
	return best;
}

// Neon palette: used instead of the theme's shades when the "colors" setting is "neon".
type Rgb = [number, number, number];
type Palette = "theme" | "neon";
const PALETTES: Record<Palette, string> = {
	theme: "Theme (match your pi theme)",
	neon: "Neon (the game's yellow and cyan)",
};
const PALETTE_NAMES = Object.keys(PALETTES) as Palette[];
const isPalette = (v: unknown): v is Palette => typeof v === "string" && Object.hasOwn(PALETTES, v);
const NEON: Partial<Record<Role, Rgb>> = {
	cyan: [55, 235, 243], // #37ebf3
	warning: [252, 238, 10], // #fcee0a
	error: [255, 0, 60], // #ff003c
	syntaxKeyword: [255, 0, 60],
};
let palette: Palette = "theme";

/**
 * Nearest xterm 256-color cube index, for terminals without truecolor. Rounds each channel
 * the way pi rounds theme colors, so neon and the netrunner theme match in 256-color mode.
 * (pi's grayscale fallback only applies to near-neutral colors, which neon doesn't use.)
 */
function to256(rgb: Rgb): number {
	const LEVELS = [0, 95, 135, 175, 215, 255];
	const nearest = (v: number) =>
		LEVELS.reduce((best, level, i) => (Math.abs(v - level) < Math.abs(v - LEVELS[best]!) ? i : best), 0);
	const [r, g, b] = rgb.map(nearest) as Rgb;
	return 16 + 36 * r + 6 * g + b;
}

function fg(theme: Theme, role: Role, text: string): string {
	const neon = palette === "neon" ? NEON[role] : undefined;
	if (neon) {
		const code = theme.getColorMode() === "truecolor" ? `38;2;${neon.join(";")}` : `38;5;${to256(neon)}`;
		return `\x1b[${code}m${text}\x1b[39m`;
	}
	return theme.fg(role === "cyan" ? cyanRole(theme) : role, text);
}

export const PHRASES = [
	// Netrunning
	"Jacking in...",
	"Breaching protocol...",
	"Uploading quickhack...",
	"Decrypting Arasaka ICE...",
	"Pinging the local subnet...",
	"Spinning up a ping daemon...",
	"Slotting an ICEpick daemon...",
	"Running Mass Vulnerability...",
	"Datamining the access point...",
	"Queuing a Contagion hack...",
	"Rebooting their optics...",
	"Short-circuiting enemy cyberware...",
	"Overheating a Maelstrom ganger...",
	"Spoofing the camera feed...",
	"Routing through an old Net node...",
	"Outrunning black ICE...",
	"Dodging NetWatch...",
	"Peeking past the Blackwall...",
	"Looking for Bartmoss's backdoor...",
	"Cooling cyberdeck RAM...",
	// Cyberware and gear
	"Scanning with Kiroshi optics...",
	"Calibrating Sandevistan...",
	"Triggering Kerenzikov...",
	"Sharpening the Mantis Blades...",
	"Tightening the monowire...",
	"Charging the Gorilla Arms...",
	"Syncing the Smart Link...",
	"Recharging the optical camo...",
	"Polishing the Malorian 3516...",
	"Installing a new cyberdeck...",
	"Getting Vik to check the chrome...",
	"Keeping cyberpsychosis at bay...",
	"Stabilizing the Relic...",
	"Backing up the engram...",
	// People of Night City
	"Wake up, Samurai...",
	"Consulting Johnny Silverhand...",
	"Riding shotgun with Jackie...",
	"Getting a lift from Panam...",
	"Waiting on Judy's BD edit...",
	"Drawing a card from Misty's tarot...",
	"Following Takemura's lead...",
	"Syncing with Alt Cunningham...",
	"Asking Delamain for a route...",
	"Letting T-Bug handle the ICE...",
	"Hearing out Dex's pitch...",
	"Owing Rogue another favor...",
	"Ordering the usual from Claire...",
	"Jamming with Kerry Eurodyne...",
	"Working a case with River...",
	"Stopping by Mama Welles' for dinner...",
	"Sitting through a Padre sermon...",
	"Haggling with Wakako...",
	"Talking shop with Dakota...",
	"Taking a gig from Regina...",
	"Getting Mr. Hands on the line...",
	"Checking in with Solomon Reed...",
	"Stalling Songbird...",
	"Ignoring Mr. Blue Eyes...",
	"Hoping Adam Smasher is off shift...",
	"Browsing Nix's cyberdecks...",
	"Chatting with Brendan the vending machine...",
	"Asking Rebecca to cover the flank...",
	"Taking Lucy to the moon...",
	"Waiting on a fixer callback...",
	// Places
	"Taking the NCART to Watson...",
	"Bargain hunting in Kabuki Market...",
	"Grabbing noodles in Japantown...",
	"Picking up chrome in Little China...",
	"Hanging out at Lizzie's Bar...",
	"Cutting a deal at the Afterlife...",
	"Laying low at Totentanz...",
	"Refilling coffee at Tom's Diner...",
	"Booking a table at Embers...",
	"Riding the H10 elevator...",
	"Crossing Corpo Plaza unnoticed...",
	"Sneaking into Konpeki Plaza...",
	"Scaling Arasaka Tower...",
	"Taking the long way through Pacifica...",
	"Watching the smog over Santo Domingo...",
	"Chasing a lead in Dogtown...",
	"Staking out the Black Sapphire...",
	"Crossing the Badlands...",
	"Checking into the Sunset Motel...",
	// Gangs, corps and cops
	"Sneaking past the Tyger Claws...",
	"Nodding to the Valentinos in Heywood...",
	"Negotiating with the Voodoo Boys...",
	"Keeping the Mox on speed dial...",
	"Avoiding the Scavs...",
	"Racing the Wraiths...",
	"Rolling with the Aldecaldos...",
	"Dodging NCPD scanners...",
	"Outrunning MaxTac...",
	"Renewing the Trauma Team plan...",
	"Staying off Militech's radar...",
	"Signing nothing with Arasaka...",
	"Avoiding Kurt Hansen's Barghest...",
	// Rides
	"Tuning the Quadra Turbo-R...",
	"Hot-wiring an Arch Nazaré...",
	"Flooring it in Johnny's ride...",
	"Fixing the Mackinaw's suspension...",
	"Hitching a ride on an AV...",
	// Media and culture
	"Tuning into 89.7 Growl FM...",
	"Switching to 107.3 Morro Rock Radio...",
	"Vibing to 92.9 Night FM...",
	"Cranking up Chippin' In...",
	"Running a braindance...",
	"Reading the shard...",
	"Watching N54 News...",
	"Grabbing a Nicola on the corner...",
	"Eating vending machine scop...",
	// Street talk
	"Cooking up something preem, choom...",
	"Trying not to be a gonk...",
	"Wiring eddies to the fixer...",
	"Counting the eddies twice...",
	"Nova. Almost there...",
];

const FIXER_CALL = "Incoming call from your fixer...";
const SIGNAL_MASKED = "SIGNAL MASKED · awaiting your call";

const TICK_MS = 50;
const ROTATE_MS = 2500; // time each random line stays up
const REVEAL_MS = 400; // decrypt reveal duration for a new line
const GLITCH_MS = 150;
const GLITCH_EVERY_MS = 8000; // average gap between glitch flashes
const TRACE_DELAY_MS = 10_000; // trace meter appears after this long
const TRACE_FULL_MS = 120_000; // 0% -> 100%
const TRACE_ALERT_MS = 3000; // "TRACE COMPLETE" blink, then the trace restarts
const OUTCOME_MS = 6000;
const ICE_MS = 1500; // "ICE DETECTED" alert after a failed tool
const ICE_TRACE_BOOST_MS = 18_000; // each failure pushes the trace 15% closer
const HUMANITY_WARN = 25; // below this, the humanity meter warns about cyberpsychosis
const MAX_TOOL_DETAIL = 48;

const SCRAMBLE = "01<>/\\|#%&$@ABCDEF";
const GLITCH = "░▒▓█▚▞";
const NOISE_FRAMES = 48; // pre-rolled random braille frames; enough that the loop isn't noticeable

const colored = (theme: Theme, glyphs: string[], roles: Role[]) =>
	glyphs.map((g, i) => fg(theme, roles[i % roles.length]!, g));

const SPINNERS = {
	noise: {
		label: "Data noise",
		sample: "⢔⡱⣏",
		build: (theme: Theme): WorkingIndicatorOptions => ({
			frames: colored(
				theme,
				Array.from({ length: NOISE_FRAMES }, () => String.fromCharCode(0x2800 + Math.floor(Math.random() * 256))),
				[PRIMARY, EXTRA, HIGHLIGHT],
			),
			intervalMs: 80,
		}),
	},
	neon: {
		label: "Neon blocks",
		sample: "▖▘▝▗",
		build: (theme: Theme) => ({
			frames: colored(theme, ["▖", "▘", "▝", "▗"], [HIGHLIGHT, PRIMARY, ALERT, PRIMARY]),
			intervalMs: 110,
		}),
	},
	uplink: {
		label: "Uplink bars",
		sample: "▁▃▅▇",
		build: (theme: Theme) => {
			const levels = "▁▂▃▄▅▆▇█";
			const frames = [..."▁▂▃▄▅▆▇█▇▆▅▄▃▂"].map((c) => {
				const level = levels.indexOf(c);
				return fg(theme, level < 3 ? PRIMARY : level < 6 ? HIGHLIGHT : ALERT, c);
			});
			return { frames, intervalMs: 70 };
		},
	},
	scanner: {
		label: "Scanner sweep",
		sample: "▱▰▰▱▱",
		build: (theme: Theme) => {
			const width = 5;
			const positions = [0, 1, 2, 3, 4, 3, 2, 1];
			const frames = positions.map((p) =>
				Array.from({ length: width }, (_, i) =>
					i === p ? fg(theme, PRIMARY, "▰") : Math.abs(i - p) === 1 ? fg(theme, ALERT, "▰") : fg(theme, FAINT, "▱"),
				).join(""),
			);
			return { frames, intervalMs: 90 };
		},
	},
	shade: {
		label: "Glitch shade",
		sample: "░▒▓█",
		build: (theme: Theme) => ({
			frames: colored(theme, ["░", "▒", "▓", "█", "▓", "▒"], [PRIMARY, PRIMARY, HIGHLIGHT, ALERT, HIGHLIGHT, PRIMARY]),
			intervalMs: 100,
		}),
	},
	flicker: {
		label: "Diagonal flicker",
		sample: "▚▞",
		build: (theme: Theme) => ({ frames: colored(theme, ["▚", "▞"], [PRIMARY, ALERT]), intervalMs: 140 }),
	},
	optic: {
		label: "Kiroshi optic",
		sample: "◐◓◑◒",
		build: (theme: Theme) => ({
			frames: colored(theme, ["◐", "◓", "◑", "◒"], [PRIMARY, HIGHLIGHT, PRIMARY, ALERT]),
			intervalMs: 120,
		}),
	},
} satisfies Record<string, { label: string; sample: string; build: (theme: Theme) => WorkingIndicatorOptions }>;

type SpinnerName = keyof typeof SPINNERS;
const SPINNER_NAMES = Object.keys(SPINNERS) as SpinnerName[];
const DEFAULT_SPINNER: SpinnerName = "noise";
const isSpinner = (v: unknown): v is SpinnerName => typeof v === "string" && Object.hasOwn(SPINNERS, v);

// --- Settings (<agent-dir>/netrunner.json) --------------------------------

const configPath = () => path.join(getAgentDir(), "netrunner.json");

function readConfig(): { data: Record<string, unknown>; error?: string } {
	try {
		const data: unknown = JSON.parse(fs.readFileSync(configPath(), "utf8"));
		if (data && typeof data === "object" && !Array.isArray(data)) return { data: data as Record<string, unknown> };
		return { data: {}, error: "expected a JSON object" };
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return { data: {} };
		return { data: {}, error: (err as Error).message };
	}
}

function writeConfig(patch: Record<string, unknown>): void {
	const { data, error } = readConfig();
	// Don't silently replace a file the user broke by hand.
	if (error) throw new Error(`${configPath()} is invalid (${error}); fix or delete it first`);
	fs.writeFileSync(configPath(), `${JSON.stringify({ ...data, ...patch }, null, 2)}\n`);
}

const pick = (chars: string) => chars[Math.floor(Math.random() * chars.length)]!;

function glitch(text: string): string {
	return [...text].map((c) => (c !== " " && Math.random() < 0.2 ? pick(GLITCH) : c)).join("");
}

/** Strip terminal escapes and control characters from untrusted text (tool args come from the model). */
function sanitize(value: unknown): string {
	const text = String(value ?? "")
		.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
		.replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)?/g, "")
		.replace(/[\x00-\x1f\x7f-\x9f]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
	return text.length > MAX_TOOL_DETAIL ? `${text.slice(0, MAX_TOOL_DETAIL - 1)}…` : text;
}

/** "Label: detail", or "Label..." when the tool gave nothing to show. */
const describe = (label: string, detail: string) => (detail ? `${label}: ${detail}` : `${label}...`);

function toolLine(toolName: string, args: Record<string, unknown> | undefined): string {
	const a = args ?? {};
	const file = () => sanitize(a.path || a.file_path ? path.basename(String(a.path ?? a.file_path)) : "");
	switch (toolName) {
		case "bash":
			return describe("Uploading quickhack", sanitize(a.command));
		case "read":
			return describe("Scanning shard", file());
		case "edit":
			return describe("Rewriting ICE", file());
		case "write":
			return describe("Burning shard", file());
		case "grep":
		case "find": {
			const pattern = sanitize(a.pattern);
			return pattern ? `Pinging the subnet for "${pattern}"` : "Pinging the subnet...";
		}
		case "ls":
			return describe("Mapping the subnet", sanitize(a.path ?? "."));
		case "web_search":
			return describe("Querying the Net", sanitize(a.query));
		case "web_fetch": {
			let host = "";
			try {
				host = new URL(String(a.url)).host;
			} catch {}
			const target = sanitize(host || a.url);
			return target ? `Jacking into ${target}` : "Jacking into the Net...";
		}
		case "codemode":
			return "Compiling a custom quickhack...";
		case "bg_run":
			return describe("Deploying a background daemon", sanitize(a.name || a.command));
		case "bg_delegate":
			return describe("Hiring a netrunner crew", sanitize(a.name));
		default: {
			// MCP tools are named mcp__<server>__<tool>.
			const mcp = toolName.match(/^mcp__(.+?)__(.+)$/);
			if (mcp) return describe(`Breaching the ${sanitize(mcp[1])} subnet`, sanitize(mcp[2]));
			return describe("Running daemon", sanitize(toolName));
		}
	}
}

interface Run {
	ctx: ExtensionContext;
	start: number;
	line: string;
	lineStart: number;
	nextRotate: number;
	activeTools: number;
	glitchUntil: number;
	iceUntil: number;
	traceBoost: number;
	lastMessage: string;
	promptDepth: number; // blocking dialogs open right now
	maskedAt: number | undefined; // when the first of them opened
	pausedMs: number; // time spent waiting on dialogs, left out of the trace and the run time
	// Run log totals across every model response in the run.
	input: number;
	output: number;
	streamMs: number; // time spent streaming responses, for tok/s
	streamStart: number | undefined;
	thinkingMs: number;
	thinkingStart: number | undefined;
	// The response streaming right now; its usage is only final at message_end.
	liveChars: number;
	liveInput: number;
}

/** What the run log entry stores; rendered with the current theme when the transcript draws. */
export interface RunLog {
	outcome: "completed" | "aborted" | "error";
	durationMs: number;
	thinkingMs: number;
	input: number;
	output: number;
	streamMs: number;
}

const RUN_LOG_ENTRY = "netrunner-run-log";

const secs = (ms: number) => `${Math.max(1, Math.round(ms / 1000))}s`;
const count = (n: number) =>
	n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n);

/** One transcript line: "◢ RUN LOG ◤ 34s jacked in · 3s deep dive · uplink 18 · downlink 1.8k · 92 tok/s". */
export function renderRunLog(theme: Theme, log: RunLog): string {
	const color: ThemeColor = log.outcome === "aborted" ? "warning" : log.outcome === "error" ? "error" : "success";
	const dim = (s: string) => fg(theme, FAINT, s);
	const val = (s: string) => fg(theme, PRIMARY, s);
	const parts = [`${val(secs(log.durationMs))} ${dim("jacked in")}`];
	if (log.thinkingMs >= 500) parts.push(`${val(secs(log.thinkingMs))} ${dim("deep dive")}`);
	parts.push(`${dim("uplink")} ${val(count(log.input))}`, `${dim("downlink")} ${val(count(log.output))}`);
	if (log.output > 0 && log.streamMs > 0) {
		parts.push(fg(theme, HIGHLIGHT, `${Math.round(log.output / (log.streamMs / 1000))} tok/s`));
	}
	return `${fg(theme, color, "◢")} ${fg(theme, HIGHLIGHT, "RUN LOG")} ${fg(theme, color, "◤")} ${parts.join(dim(" · "))}`;
}

/** Time a run has spent waiting on you, including a dialog that is still open. */
const pausedFor = (r: Run, now: number) => r.pausedMs + (r.maskedAt === undefined ? 0 : now - r.maskedAt);

export default function (pi: ExtensionAPI) {
	let enabled = true;
	let spinner: SpinnerName = DEFAULT_SPINNER;
	let humanityOn = true;
	let run: Run | undefined;
	let ticker: ReturnType<typeof setInterval> | undefined;
	let outcomeTimer: ReturnType<typeof setTimeout> | undefined;
	let outcome: "completed" | "aborted" | "error" = "completed";
	let lastPhrase = -1;
	let fixerCall = false; // the next run was started by an extension, such as a finished background task

	// Shuffle-bag: every phrase is shown once before any repeats.
	let bag: number[] = [];
	const randomPhrase = () => {
		if (bag.length === 0) {
			bag = PHRASES.map((_, i) => i);
			for (let i = bag.length - 1; i > 0; i--) {
				const j = Math.floor(Math.random() * (i + 1));
				[bag[i], bag[j]] = [bag[j]!, bag[i]!];
			}
			// Don't open the new round with the phrase that closed the last one.
			if (bag.at(-1) === lastPhrase) [bag[0], bag[bag.length - 1]] = [bag[bag.length - 1]!, bag[0]!];
		}
		lastPhrase = bag.pop()!;
		return PHRASES[lastPhrase]!;
	};

	const setLine = (r: Run, line: string, now = Date.now()) => {
		r.line = line;
		r.lineStart = now;
		r.nextRotate = now + ROTATE_MS;
	};

	const renderLine = (r: Run, theme: Theme, now: number): string => {
		if (r.maskedAt !== undefined) return fg(theme, HIGHLIGHT, SIGNAL_MASKED);
		if (now < r.iceUntil) return `${fg(theme, ALERT, "!! ICE DETECTED !!")} ${fg(theme, ALERT, glitch(r.line))}`;
		const elapsed = now - r.lineStart;
		if (elapsed < REVEAL_MS) {
			// Decrypt reveal: resolved prefix, scrambled tail.
			const chars = [...r.line];
			const done = Math.floor((elapsed / REVEAL_MS) * chars.length);
			const tail = chars
				.slice(done)
				.map((c) => (c === " " ? c : pick(SCRAMBLE)))
				.join("");
			return fg(theme, PRIMARY, chars.slice(0, done).join("")) + fg(theme, FAINT, tail);
		}
		if (now < r.glitchUntil) return fg(theme, ALERT, glitch(r.line));
		return fg(theme, PRIMARY, r.line);
	};

	const renderTrace = (r: Run, theme: Theme, now: number): string => {
		const t = now - r.start - pausedFor(r, now) - TRACE_DELAY_MS + r.traceBoost;
		if (t < 0) return "";
		const phase = t % (TRACE_FULL_MS + TRACE_ALERT_MS);
		if (phase >= TRACE_FULL_MS) {
			const blinkOn = Math.floor((phase - TRACE_FULL_MS) / 300) % 2 === 0;
			return `  ${blinkOn ? fg(theme, "error", "TRACE COMPLETE") : " ".repeat(14)}`;
		}
		const pct = Math.floor((phase / TRACE_FULL_MS) * 100);
		const color: ThemeColor = pct < 50 ? "success" : pct < 80 ? "warning" : "error";
		return `  ${fg(theme, FAINT, "TRACE")} ${fg(theme, color, `${String(pct).padStart(2)}%`)}`;
	};

	/** Live run stats after the loader line: "· 12s · UP 18 DN 1.2k · 85 tok/s". Output is estimated while it streams. */
	const renderStats = (r: Run, theme: Theme, now: number): string => {
		const dim = (s: string) => fg(theme, FAINT, s);
		const val = (s: string) => fg(theme, PRIMARY, s);
		const input = r.input + r.liveInput;
		const output = r.output + Math.ceil(r.liveChars / 4);
		const streamMs = r.streamMs + (r.streamStart === undefined ? 0 : now - r.streamStart);
		let text = `  ${dim("·")} ${val(secs(now - r.start - pausedFor(r, now)))}`;
		if (input || output) text += ` ${dim("· UP")} ${val(count(input))} ${dim("DN")} ${val(count(output))}`;
		if (output && streamMs >= 1000) text += ` ${dim("·")} ${fg(theme, HIGHLIGHT, `${Math.round(output / (streamMs / 1000))} tok/s`)}`;
		return text;
	};

	const tick = () => {
		const r = run;
		if (!r) return;
		const now = Date.now();
		const theme = r.ctx.ui.theme;

		if (r.activeTools === 0 && r.maskedAt === undefined && now >= r.nextRotate) {
			setLine(r, randomPhrase(), now);
		}
		const revealing = now - r.lineStart < REVEAL_MS;
		if (!revealing && now >= r.glitchUntil && Math.random() < TICK_MS / GLITCH_EVERY_MS) {
			r.glitchUntil = now + GLITCH_MS;
		}

		const message = renderLine(r, theme, now) + renderTrace(r, theme, now) + renderStats(r, theme, now);
		if (message !== r.lastMessage) {
			r.lastMessage = message;
			r.ctx.ui.setWorkingMessage(message);
		}
	};

	const stopRun = () => {
		clearInterval(ticker);
		ticker = undefined;
		run = undefined;
	};

	const startRun = (ctx: ExtensionContext) => {
		if (run) {
			// Automatic continuation of the same run: keep the trace clock, refresh ctx.
			run.ctx = ctx;
			return;
		}
		const now = Date.now();
		run = {
			ctx,
			start: now,
			line: "",
			lineStart: now,
			nextRotate: now,
			activeTools: 0,
			glitchUntil: 0,
			iceUntil: 0,
			traceBoost: 0,
			lastMessage: "",
			promptDepth: 0,
			maskedAt: undefined,
			pausedMs: 0,
			input: 0,
			output: 0,
			streamMs: 0,
			streamStart: undefined,
			thinkingMs: 0,
			thinkingStart: undefined,
			liveChars: 0,
			liveInput: 0,
		};
		setLine(run, fixerCall ? FIXER_CALL : randomPhrase(), now);
		fixerCall = false;
		tick();
		ticker = setInterval(tick, TICK_MS);
		ticker.unref?.();
	};

	const clearOutcome = (ctx: ExtensionContext) => {
		clearTimeout(outcomeTimer);
		outcomeTimer = undefined;
		ctx.ui.setStatus("netrunner", undefined);
	};

	/** Show a short message in the footer for a few seconds, replacing the previous one. */
	const flash = (ctx: ExtensionContext, color: Role, text: string, detail?: string) => {
		const theme = ctx.ui.theme;
		clearOutcome(ctx);
		ctx.ui.setStatus("netrunner", fg(theme, color, `◆ ${text}`) + (detail ? ` ${fg(theme, FAINT, detail)}` : ""));
		outcomeTimer = setTimeout(() => clearOutcome(ctx), OUTCOME_MS);
		outcomeTimer.unref?.();
	};

	const showOutcome = (ctx: ExtensionContext, durationMs: number) => {
		const secs = Math.max(1, Math.round(durationMs / 1000));
		const [color, text]: [ThemeColor, string] =
			outcome === "aborted"
				? ["warning", "Jacked out"]
				: outcome === "error"
					? ["error", "Flatlined"]
					: ["success", "Breach successful"];
		flash(ctx, color, text, `${secs}s`);
	};

	/** The startup banner; `boot` plays the boot sequence once before it settles. */
	const setBanner = (ctx: ExtensionContext, boot = false) => {
		ctx.ui.setHeader((tui, theme) => {
			const bootStart = Date.now();
			const elapsed = () => (boot ? Date.now() - bootStart : BOOT_MS);
			// Redraw until the sequence ends; the last frame draws the settled banner.
			let timer: ReturnType<typeof setTimeout> | undefined;
			const nextFrame = () => {
				timer = setTimeout(() => {
					tui.requestRender();
					if (elapsed() < BOOT_MS) nextFrame();
				}, BOOT_FRAME_MS);
				timer.unref?.();
			};
			if (boot) nextFrame();
			return {
				render(width: number): string[] {
					const t = elapsed();
					return ["", ...bootLogo(renderLogo(theme, width), t), "", renderTagline(theme, width, t), ""];
				},
				invalidate() {},
				dispose() {
					clearTimeout(timer);
				},
			};
		});
	};

	const applyIndicator = (ctx: ExtensionContext) => {
		ctx.ui.setWorkingIndicator(SPINNERS[spinner].build(ctx.ui.theme));
	};

	/** Humanity meter: the context window left, as cyberware eats into your humanity. */
	const updateHumanity = (ctx: ExtensionContext) => {
		if (!active(ctx)) return;
		if (!humanityOn) return ctx.ui.setStatus("netrunner-humanity", undefined);
		const theme = ctx.ui.theme;
		const percent = ctx.getContextUsage()?.percent;
		if (percent === undefined || percent === null) {
			ctx.ui.setStatus("netrunner-humanity", fg(theme, FAINT, "HUMANITY --"));
			return;
		}
		const humanity = Math.max(0, Math.round(100 - percent));
		const color: ThemeColor = humanity >= 50 ? "success" : humanity >= HUMANITY_WARN ? "warning" : "error";
		const warning = humanity < HUMANITY_WARN ? fg(theme, "error", " cyberpsychosis risk: /compact") : "";
		ctx.ui.setStatus("netrunner-humanity", `${fg(theme, FAINT, "HUMANITY")} ${fg(theme, color, `${humanity}%`)}${warning}`);
	};

	const applyStatic = (ctx: ExtensionContext, boot = false) => {
		if (enabled) {
			applyIndicator(ctx);
			ctx.ui.setHiddenThinkingLabel(fg(ctx.ui.theme, "thinkingText", "Netrunning..."));
			setBanner(ctx, boot);
			updateHumanity(ctx);
		} else {
			ctx.ui.setWorkingIndicator();
			ctx.ui.setHiddenThinkingLabel();
			ctx.ui.setWorkingMessage();
			ctx.ui.setHeader(undefined);
			ctx.ui.setStatus("netrunner-humanity", undefined);
			clearOutcome(ctx);
		}
	};

	const active = (ctx: ExtensionContext) => enabled && ctx.mode === "tui";

	pi.on("session_start", async (event, ctx) => {
		if (ctx.mode !== "tui") return;
		const { data, error } = readConfig();
		if (error) ctx.ui.notify(`netrunner: ignoring ${configPath()}: ${error}`, "warning");
		spinner = isSpinner(data.spinner) ? data.spinner : DEFAULT_SPINNER;
		palette = isPalette(data.colors) ? data.colors : "theme";
		humanityOn = typeof data.humanity === "boolean" ? data.humanity : true;
		applyStatic(ctx, event.reason === "startup"); // reloads and resumes skip the boot sequence
	});

	pi.on("before_agent_start", async (event) => {
		fixerCall = event.messageType === "custom";
	});

	pi.on("agent_start", async (_event, ctx) => {
		if (!active(ctx)) return;
		clearOutcome(ctx);
		outcome = "completed";
		if (!run) applyIndicator(ctx); // re-read theme colors in case the theme changed
		startRun(ctx);
	});

	// Calls a codemode script makes keep the script's own line up.
	pi.on("tool_execution_start", async (event) => {
		if (!run || event.parentToolCallId) return;
		run.activeTools++;
		setLine(run, toolLine(event.toolName, event.args));
	});

	pi.on("tool_execution_end", async (event) => {
		if (!run || event.parentToolCallId) return;
		if (event.isError) {
			run.iceUntil = Date.now() + ICE_MS;
			run.traceBoost += ICE_TRACE_BOOST_MS;
		}
		// A fast tool's line stays up for the rest of its rotation.
		run.activeTools = Math.max(0, run.activeTools - 1);
	});

	pi.on("turn_end", async (_event, ctx) => updateHumanity(ctx));

	// Run log bookkeeping: stream time, thinking time and token usage per response.
	const endThinking = (r: Run, now: number) => {
		if (r.thinkingStart === undefined) return;
		r.thinkingMs += now - r.thinkingStart;
		r.thinkingStart = undefined;
	};

	pi.on("message_start", async (event) => {
		if (!run || event.message.role !== "assistant") return;
		run.streamStart = Date.now();
		run.liveChars = 0;
		run.liveInput = 0;
	});

	pi.on("message_update", async (event) => {
		if (!run) return;
		const e = event.assistantMessageEvent;
		if (e.type === "thinking_start") run.thinkingStart ??= Date.now();
		else if (e.type === "thinking_end") endThinking(run, Date.now());
		else if (e.type === "text_delta" || e.type === "thinking_delta" || e.type === "toolcall_delta") {
			run.liveChars += e.delta.length;
		}
		if (event.message.role === "assistant") run.liveInput = event.message.usage?.input || run.liveInput;
	});

	pi.on("message_end", async (event) => {
		if (!run || event.message.role !== "assistant") return;
		const now = Date.now();
		endThinking(run, now);
		if (run.streamStart !== undefined) run.streamMs += now - run.streamStart;
		run.streamStart = undefined;
		run.liveChars = 0;
		run.liveInput = 0;
		run.input += event.message.usage?.input ?? 0;
		run.output += event.message.usage?.output ?? 0;
	});

	pi.on("session_compact", async (_event, ctx) => updateHumanity(ctx));

	pi.on("agent_before_settle", async (event) => {
		outcome = event.outcome;
	});

	pi.on("agent_settled", async (_event, ctx) => {
		const now = Date.now();
		const r = run;
		const duration = r ? now - r.start - pausedFor(r, now) : undefined;
		stopRun();
		if (r && duration !== undefined && active(ctx)) {
			showOutcome(ctx, duration);
			pi.appendEntry<RunLog>(RUN_LOG_ENTRY, {
				outcome,
				durationMs: duration,
				thinkingMs: r.thinkingMs,
				input: r.input,
				output: r.output,
				streamMs: r.streamMs,
			});
		}
		updateHumanity(ctx);
	});

	pi.registerEntryRenderer<RunLog>(RUN_LOG_ENTRY, (entry, _options, theme) => ({
		render: (width: number) => {
			if (!entry.data) return [];
			return ["", mapVisible(renderRunLog(theme, entry.data), (c, x) => (x < width ? c : null))];
		},
		invalidate() {},
	}));

	// Signal masked: while a dialog waits on you, NetWatch loses the trail and the clock stops.
	pi.on("ui_prompt_start", async () => {
		if (run && run.promptDepth++ === 0) run.maskedAt = Date.now();
	});

	pi.on("ui_prompt_end", async () => {
		if (!run || run.promptDepth === 0) return;
		if (--run.promptDepth === 0 && run.maskedAt !== undefined) {
			run.pausedMs += Date.now() - run.maskedAt;
			run.maskedAt = undefined;
		}
	});

	pi.on("session_shutdown", async () => {
		stopRun();
		clearTimeout(outcomeTimer);
	});

	const setEnabled = (ctx: ExtensionContext, on: boolean) => {
		enabled = on;
		stopRun();
		applyStatic(ctx);
		if (enabled && ctx.mode === "tui" && !ctx.isIdle()) startRun(ctx);
		ctx.ui.notify(enabled ? "Jacked in." : "Jacked out.", "info");
	};

	/** Persist a setting; if that fails, the change still applies for this session. */
	const save = (ctx: ExtensionContext, patch: Record<string, unknown>, what: string) => {
		try {
			writeConfig(patch);
			ctx.ui.notify(`${what}.`, "info");
		} catch (err) {
			ctx.ui.notify(`${what} for this session, but not saved: ${(err as Error).message}`, "warning");
		}
	};

	const setSpinner = (ctx: ExtensionContext, name: SpinnerName) => {
		spinner = name;
		if (enabled && ctx.mode === "tui") applyIndicator(ctx);
		save(ctx, { spinner: name }, `Spinner set to ${SPINNERS[name].label}`);
	};

	const setPalette = (ctx: ExtensionContext, name: Palette) => {
		palette = name;
		if (enabled && ctx.mode === "tui") applyStatic(ctx); // recolor spinner, label and banner
		save(ctx, { colors: name }, `Colors set to ${name}`);
	};

	const pickPalette = async (ctx: ExtensionContext) => {
		const options = PALETTE_NAMES.map((name) => `${PALETTES[name]}${name === palette ? "  (current)" : ""}`);
		const choice = await ctx.ui.select("Netrunner colors", options);
		const name = choice === undefined ? undefined : PALETTE_NAMES[options.indexOf(choice)];
		if (name) setPalette(ctx, name);
	};

	const setHumanity = (ctx: ExtensionContext, on: boolean) => {
		humanityOn = on;
		updateHumanity(ctx);
		save(ctx, { humanity: on }, `Humanity meter ${on ? "on" : "off"}`);
	};

	const pickHumanity = async (ctx: ExtensionContext) => {
		const options = ["On", "Off"].map((o) => `${o}${(o === "On") === humanityOn ? "  (current)" : ""}`);
		const choice = await ctx.ui.select("Netrunner humanity meter", options);
		if (choice !== undefined) setHumanity(ctx, choice.startsWith("On"));
	};

	const pickSpinner = async (ctx: ExtensionContext) => {
		const options = SPINNER_NAMES.map((name) => {
			const s = SPINNERS[name];
			return `${s.sample.padEnd(6)} ${s.label}${name === spinner ? "  (current)" : ""}`;
		});
		const choice = await ctx.ui.select("Netrunner spinner", options);
		const name = choice === undefined ? undefined : SPINNER_NAMES[options.indexOf(choice)];
		if (name) setSpinner(ctx, name);
	};

	const openMenu = async (ctx: ExtensionContext) => {
		const spinnerItem = `Spinner: ${SPINNERS[spinner].label}`;
		const colorsItem = `Colors: ${palette === "neon" ? "Neon" : "Theme"}`;
		const humanityItem = `Humanity meter: ${humanityOn ? "On" : "Off"}`;
		const toggleItem = enabled ? "Turn off (this session)" : "Turn on";
		const choice = await ctx.ui.select("Netrunner", [spinnerItem, colorsItem, humanityItem, toggleItem]);
		if (choice === spinnerItem) await pickSpinner(ctx);
		else if (choice === colorsItem) await pickPalette(ctx);
		else if (choice === humanityItem) await pickHumanity(ctx);
		else if (choice === toggleItem) setEnabled(ctx, !enabled);
	};

	const usage = `/netrunner [on | off | spinner [${SPINNER_NAMES.join("|")}] | colors [${PALETTE_NAMES.join("|")}] | humanity [on|off]]`;

	pi.registerCommand("netrunner", {
		description: "Netrunner settings: opens a menu, or use on | off | spinner [name] | colors [theme|neon] | humanity [on|off]",
		getArgumentCompletions: (prefix) => {
			const values = prefix.startsWith("spinner ")
				? SPINNER_NAMES.map((n) => `spinner ${n}`)
				: prefix.startsWith("colors ")
					? PALETTE_NAMES.map((n) => `colors ${n}`)
					: prefix.startsWith("humanity ")
						? ["humanity on", "humanity off"]
						: ["on", "off", "spinner", "colors", "humanity"];
			return values.filter((v) => v.startsWith(prefix)).map((v) => ({ value: v, label: v }));
		},
		handler: async (args, ctx) => {
			const [cmd = "", name] = args.trim().toLowerCase().split(/\s+/);
			if (cmd === "on" || cmd === "off") return setEnabled(ctx, cmd === "on");
			if (cmd === "spinner" && name) {
				if (isSpinner(name)) return setSpinner(ctx, name);
				return ctx.ui.notify(`Unknown spinner "${name}". Options: ${SPINNER_NAMES.join(", ")}`, "error");
			}
			if (cmd === "colors" && name) {
				if (isPalette(name)) return setPalette(ctx, name);
				return ctx.ui.notify(`Unknown colors "${name}". Options: ${PALETTE_NAMES.join(", ")}`, "error");
			}
			if (cmd === "humanity" && name) {
				if (name === "on" || name === "off") return setHumanity(ctx, name === "on");
				return ctx.ui.notify(`Unknown humanity setting "${name}". Options: on, off`, "error");
			}
			if (!ctx.hasUI) return ctx.ui.notify(`Usage: ${usage}`, "info");
			if (cmd === "spinner") return pickSpinner(ctx);
			if (cmd === "colors") return pickPalette(ctx);
			if (cmd === "humanity") return pickHumanity(ctx);
			if (cmd === "") return openMenu(ctx);
			ctx.ui.notify(`Usage: ${usage}`, "error");
		},
	});
}

// --- Startup banner -------------------------------------------------------
// Block letters in yellow with a thin cyan line shadow and a few glitch streaks,
// after the game's logo. Terminals narrower than 80 columns get a compact version.

const BIG_FONT: Record<string, string[]> = {
	N: ["███╗   ██╗", "████╗  ██║", "██╔██╗ ██║", "██║╚██╗██║", "██║ ╚████║", "╚═╝  ╚═══╝"],
	E: ["███████╗", "██╔════╝", "█████╗  ", "██╔══╝  ", "███████╗", "╚══════╝"],
	T: ["████████╗", "╚══██╔══╝", "   ██║   ", "   ██║   ", "   ██║   ", "   ╚═╝   "],
	R: ["██████╗ ", "██╔══██╗", "██████╔╝", "██╔══██╗", "██║  ██║", "╚═╝  ╚═╝"],
	U: ["██╗   ██╗", "██║   ██║", "██║   ██║", "██║   ██║", "╚██████╔╝", " ╚═════╝ "],
};
const SMALL_FONT: Record<string, string[]> = {
	N: ["╔╗╔", "║║║", "╝╚╝"],
	E: ["╔═╗", "║╣ ", "╚═╝"],
	T: ["╔╦╗", " ║ ", " ╩ "],
	R: ["╦═╗", "╠╦╝", "╩╚═"],
	U: ["╦ ╦", "║ ║", "╚═╝"],
};
const spell = (font: Record<string, string[]>) =>
	font.N!.map((_, row) => [..."NETRUNNER"].map((ch) => font[ch]![row]).join(""));
const BIG_LOGO = spell(BIG_FONT);
const SMALL_LOGO = spell(SMALL_FONT);
const BIG_WIDTH = [...BIG_LOGO[0]!].length;
const SMALL_WIDTH = [...SMALL_LOGO[0]!].length;

/** Glitch streaks: [row, from column, to column, replacement half block]. */
const STREAKS: [number, number, number, string][] = [
	[2, 13, 21, "▀"],
	[2, 53, 59, "▀"],
	[3, 35, 43, "▄"],
];

/** Letter edges that fade out in the alert color: [row, first column, glyphs]. First R and last E. */
const DECAY: [number, number, string][] = [
	[0, 30, "▓▒░"],
	[2, 30, "▓▒░"],
	[4, 68, "▓▒░"],
];

/** Signal noise framing the logo. "4E4554" is NET in hex, "01001110" is N in binary. */
function staticBand(theme: Theme): string {
	const noise = (s: string) => fg(theme, FAINT, s);
	const left = `${noise("░▒▓")}${fg(theme, PRIMARY, "█")} ${noise("0x4E4554")} ${noise("▓▒░")}`; // 17 columns
	const right = `${noise("░▒▓")} ${fg(theme, PRIMARY, "01001110")} ${fg(theme, PRIMARY, "█")}${noise("▓▒░")}`; // 17 columns
	const specks = `${" ".repeat(20)}${fg(theme, ALERT, "▖")}${" ".repeat(9)}${fg(theme, ALERT, "▝")}${" ".repeat(15)}`; // 46 columns
	return left + specks + right;
}

function tornScanline(theme: Theme): string {
	const dash = (n: number) => fg(theme, FAINT, "─ ".repeat(n));
	return `${fg(theme, FAINT, "▓▒░ ")}${dash(14)}${fg(theme, ALERT, "━━━━━")} ${dash(19)}${fg(theme, FAINT, " ░▒▓")}`; // 80 columns
}

const STATUS_TAG = "[◈ LINK UNSTABLE ◈]";

function renderTagline(theme: Theme, width: number, elapsed = BOOT_MS): string {
	const text = "▌ NET ACCESS POINT";
	const version = `pi v${VERSION}`;
	const tagline = `${fg(theme, PRIMARY, text)}  ${fg(theme, FAINT, version)}`;
	const typed = (elapsed - LOGO_MS) / TYPE_MS;
	if (typed < 1) {
		const shown = Math.floor(Math.max(0, typed) * visibleWidth(tagline));
		return mapVisible(tagline, (c, x) => (x < shown ? c : null));
	}
	const gap = BIG_WIDTH - text.length - 2 - version.length - STATUS_TAG.length;
	if (width < BIG_WIDTH || gap < 2) return tagline;
	// The status tag flickers on twice before it settles.
	const flicker = elapsed - LOGO_MS - TYPE_MS;
	if (flicker < FLICKER_MS && Math.floor(flicker / (FLICKER_MS / 4)) % 2 === 1) return tagline;
	return `${tagline}${" ".repeat(gap)}${fg(theme, ALERT, STATUS_TAG)}`;
}

// --- Boot sequence --------------------------------------------------------
// On a fresh start the logo decrypts row by row, the tagline types out and the
// status tag flickers, about a second in all. Reloads and resumes skip it.

const LOGO_MS = 500; // last logo row resolved
const ROW_REVEAL_MS = 250; // each row decrypts left to right over this long
const TYPE_MS = 200; // tagline typing
const FLICKER_MS = 300; // status tag: on, off, on, off, then settled
const BOOT_MS = LOGO_MS + TYPE_MS + FLICKER_MS;
const BOOT_FRAME_MS = 40;

const SGR = /\x1b\[[0-9;]*m/y;
const visibleWidth = (line: string) => [...line.replace(/\x1b\[[0-9;]*m/g, "")].length;

/** Rewrite each visible character of a colored line, keeping its color codes; null drops the character. */
function mapVisible(line: string, map: (c: string, x: number) => string | null): string {
	let out = "";
	let x = 0;
	for (let i = 0; i < line.length; ) {
		SGR.lastIndex = i;
		const code = SGR.exec(line);
		if (code) {
			out += code[0];
			i += code[0].length;
			continue;
		}
		const c = String.fromCodePoint(line.codePointAt(i)!);
		out += map(c, x++) ?? "";
		i += c.length;
	}
	return out;
}

/** Logo rows at `elapsed` ms into the boot: blank, then decrypting left to right, top row first. */
function bootLogo(lines: string[], elapsed: number): string[] {
	if (elapsed >= LOGO_MS) return lines;
	const stagger = lines.length > 1 ? (LOGO_MS - ROW_REVEAL_MS) / (lines.length - 1) : 0;
	return lines.map((line, row) => {
		const progress = (elapsed - row * stagger) / ROW_REVEAL_MS;
		if (progress <= 0) return "";
		if (progress >= 1) return line;
		const done = Math.floor(progress * visibleWidth(line));
		return mapVisible(line, (c, x) => (x < done || c === " " ? c : pick(SCRAMBLE)));
	});
}

function renderLogo(theme: Theme, width: number): string[] {
	if (width < SMALL_WIDTH) return [fg(theme, HIGHLIGHT, "NETRUNNER")];
	if (width < BIG_WIDTH) return SMALL_LOGO.map((line) => fg(theme, HIGHLIGHT, line));
	const logo = BIG_LOGO.map((line, row) =>
		[...line]
			.map((c, x) => {
				if (c === " ") return c;
				if (c !== "█") return fg(theme, PRIMARY, c); // box-drawing shadow
				const decay = DECAY.find(([r, from, glyphs]) => r === row && x >= from && x < from + glyphs.length);
				if (decay) return fg(theme, ALERT, decay[2][x - decay[1]]!);
				const streak = STREAKS.find(([r, from, to]) => r === row && x >= from && x <= to);
				return fg(theme, HIGHLIGHT, streak ? streak[3] : c);
			})
			.join(""),
	);
	const subtitle = `${fg(theme, PRIMARY, "N I G H T")} ${fg(theme, FAINT, "──○──")} ${fg(theme, PRIMARY, "C I T Y")}`;
	return [staticBand(theme), ...logo, `${" ".repeat(BIG_WIDTH - 23)}${subtitle}`, tornScanline(theme)];
}
