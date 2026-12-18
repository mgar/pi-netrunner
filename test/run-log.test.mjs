import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { start, strip, useTempAgentDir } from "./helpers.mjs";

beforeEach(() => {
	useTempAgentDir();
	mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"], now: 0 });
	mock.method(Math, "random", () => 0.5); // no random glitch flashes
});
afterEach(() => {
	mock.restoreAll(); // before the timer reset, so spies don't resurrect mocked timers
	mock.timers.reset();
});

const assistant = (usage) => ({ message: { role: "assistant", usage } });

/** One model response: 1s waiting, `thinkMs` thinking, then text for the rest of `streamMs`. */
async function respond(pi, { streamMs, thinkMs = 0, input, output }) {
	await pi.emit("message_start", assistant());
	if (thinkMs) {
		await pi.emit("message_update", { ...assistant(), assistantMessageEvent: { type: "thinking_start" } });
		mock.timers.tick(thinkMs);
		await pi.emit("message_update", { ...assistant(), assistantMessageEvent: { type: "thinking_end" } });
	}
	mock.timers.tick(streamMs - thinkMs);
	await pi.emit("message_end", assistant({ input, output, cacheRead: 0, cacheWrite: 0 }));
}

test("logs run time, thinking, tokens and speed in the transcript when a run ends", async () => {
	const pi = start();
	await pi.emit("session_start");
	await pi.startRun();
	await respond(pi, { streamMs: 10_000, thinkMs: 3000, input: 12, output: 800 });
	mock.timers.tick(14_000); // a tool runs
	await respond(pi, { streamMs: 10_000, input: 6, output: 1000 });
	await pi.settle();

	assert.deepEqual(pi.transcript().map(strip), [
		"",
		"◢ RUN LOG ◤ 34s jacked in · 3s deep dive · uplink 18 · downlink 1.8k · 90 tok/s",
	]);
});

test("leaves out deep dive and speed when there was nothing to measure, and fits narrow terminals", async () => {
	const pi = start();
	await pi.emit("session_start");
	await pi.startRun();
	mock.timers.tick(2000);
	await pi.settle("aborted");

	assert.equal(strip(pi.transcript()[1]), "◢ RUN LOG ◤ 2s jacked in · uplink 0 · downlink 0");
	assert.equal(strip(pi.transcript(20)[1]), "◢ RUN LOG ◤ 2s jacke");
});

test("logs nothing outside the interactive UI or while turned off", async () => {
	const rpc = start({ mode: "rpc" });
	await rpc.emit("session_start");
	await rpc.startRun();
	await rpc.settle();
	assert.equal(rpc.state.entries, undefined);

	const pi = start();
	await pi.emit("session_start");
	await pi.command("off");
	await pi.startRun();
	await pi.settle();
	assert.equal(pi.state.entries, undefined);
});

test("shows live run time, tokens and speed next to the loader, estimating output while it streams", async () => {
	const pi = start();
	await pi.emit("session_start");
	await pi.startRun();
	mock.timers.tick(1000);
	assert.equal(strip(pi.state.stats), "  · 1s", "just the clock before any tokens");

	await pi.emit("message_start", assistant());
	const delta = (text) =>
		pi.emit("message_update", { message: { role: "assistant", usage: { input: 12, output: 0 } }, assistantMessageEvent: { type: "text_delta", delta: text } });
	await delta("x".repeat(400)); // ~100 tokens
	mock.timers.tick(2000);
	assert.equal(strip(pi.state.stats), "  · 3s · UP 12 DN 100 · 50 tok/s");

	await pi.emit("message_end", assistant({ input: 12, output: 120 }));
	mock.timers.tick(1000); // a tool runs: speed holds
	assert.equal(strip(pi.state.stats), "  · 4s · UP 12 DN 120 · 60 tok/s", "provider usage replaces the estimate");
	await pi.settle();
});
