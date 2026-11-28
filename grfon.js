// grfon.js — what the names in a .grfon declaration mean without running the reader: the
// group `@name` refers to, every place that name is written, and the refusals
// src/services/document.ms gives for a reference the document cannot satisfy.
//
// There is no `vscode` in here, so the parse and the checks are plain functions the tests
// call; grfon-features.js turns these records into what the providers return.
//
// The parse reads a document the way GRFON does: `{...}` holds a collection, `key: value`
// is a pair, `;` separates the parts, and a value ends at `;`, `}`, or the end of its line
// (which is also where a key's own text ends, before its `:`). A backslash escapes the
// character after it, so `\@x` is text, and `//` begins a comment unless it is the `//` of a
// `://`. Nothing else is interpreted: only the group names, the kind each group holds, and
// the references matter here.

const REFERENCE = /@([A-Za-z_][A-Za-z0-9_-]*)(?:\(([^)\n]*)\))?/g;
const SPACE = " \t\r\n";
// The parts of a fragment that hold references: a value written under one of these is expanded
// as that part, so the group it names must hold that part too.
const PARTS = ["params", "provides", "facts", "once", "series", "reply"];

// ── Reading a document ──────────────────────────────────────────────────────

function parse(text) {
	const length = text.length;
	let at = 0;

	function comment() {
		return text[at] === "/" && text[at + 1] === "/" && text[at - 1] !== ":";
	}

	function skip() {
		for (;;) {
			while (at < length && SPACE.includes(text[at])) at += 1;
			if (at < length && comment()) {
				while (at < length && text[at] !== "\n") at += 1;
				continue;
			}
			break;
		}
	}

	// Where this part stops: a value at a `;`, a `}` or its line's end, a key at its `:`
	// as well, and either at a comment or at a collection that opens or closes.
	function ends(j) {
		const ch = text[j];
		if (ch === ";" || ch === "}" || ch === "{" || ch === "\n" || ch === "\r") return true;
		return ch === "/" && text[j + 1] === "/" && text[j - 1] !== ":";
	}

	function scan(from, keyed) {
		let j = from;
		while (j < length) {
			const ch = text[j];
			if (ch === "\\") {
				j += 2;
				continue;
			}
			if (keyed && ch === ":") break;
			if (ends(j)) break;
			j += 1;
		}
		return Math.min(j, length);
	}

	function span(from, to) {
		let a = from;
		let b = Math.min(to, length);
		while (a < b && SPACE.includes(text[a])) a += 1;
		while (b > a && SPACE.includes(text[b - 1])) b -= 1;
		return { start: a, end: b, text: text.slice(a, b) };
	}

	function collection(closed) {
		const node = { kind: "map", start: at, end: at, entries: [] };
		for (;;) {
			skip();
			if (at >= length) break;
			const ch = text[at];
			if (ch === ";") {
				at += 1;
				continue;
			}
			if (ch === "}") {
				at += 1;
				if (closed) break;
				continue;
			}
			node.entries.push(element());
		}
		node.end = at;
		return node;
	}

	function element() {
		const start = at;
		const stop = scan(start, true);
		if (text[stop] === ":") {
			const key = span(start, stop);
			at = stop + 1;
			return { key, value: value() };
		}
		if (text[stop] === "{") {
			at = stop + 1;
			return { value: collection(true) };
		}
		at = stop;
		return { value: { kind: "text", ...span(start, stop) } };
	}

	function value() {
		skip();
		if (at < length && text[at] === "{") {
			at += 1;
			return collection(true);
		}
		const start = at;
		const stop = scan(start, false);
		at = stop;
		return { kind: "text", ...span(start, stop) };
	}

	return collection(false);
}

// ── Where an offset is ──────────────────────────────────────────────────────

function locator(text) {
	const starts = [0];
	for (let i = 0; i < text.length; i += 1) if (text[i] === "\n") starts.push(i + 1);
	return (offset) => {
		let low = 0;
		let high = starts.length - 1;
		while (low < high) {
			const middle = (low + high + 1) >> 1;
			if (starts[middle] <= offset) low = middle;
			else high = middle - 1;
		}
		return { line: low, character: offset - starts[low] };
	};
}

function place(span, locate) {
	return { start: locate(span.start), end: locate(span.end) };
}

// ── The groups, and the references that name them ───────────────────────────

// How many arguments a group's `takes` names: a collection counts its unkeyed parts, a lone
// value is the one part, and no `takes` at all is a group that takes none.
function takesOf(body) {
	if (!body) return undefined;
	const entry = body.entries.find((each) => each.key && each.key.text === "takes");
	if (!entry) return undefined;
	if (entry.value.kind === "map") {
		return entry.value.entries.filter((each) => !each.key).length;
	}
	return entry.value.text === "" ? 0 : 1;
}

// A `use:` is read against what the reader expands: the endpoint it sits in, or the reply.
// Descending into a `reply:` turns that back off, so `use` inside a reply's map is a reply.
function contextOf(key, context) {
	if (key === "reply") return { endpoint: false };
	if (key === "endpoint" || key === "endpoints") return { endpoint: true };
	return context;
}

// A `use:` asks for the fragment it is used as. Everything else written under a fragment's part
// asks for that part: the reader expands `params: @shape` with `fragmentFor(call, "params")`, and
// provides, facts, once, series and reply the same way, so `once: @zoneFacts` is refused for a
// group that holds facts and not once.
function expectedOf(key, context) {
	if (key === "use") return context.endpoint ? "endpoint" : "reply";
	if (PARTS.includes(key)) return key;
	return undefined;
}

function referencesIn(node, expected, text, locate, found) {
	// The reader reads a reference from a value that starts with an at sign, so a `@` further
	// along a value is text - a doc string that mentions one is not a name.
	if (!node.text.startsWith("@")) return;
	REFERENCE.lastIndex = 0;
	let match;
	while ((match = REFERENCE.exec(node.text)) !== null) {
		const at = node.start + match.index;
		// `\@name` is a value that starts with an at sign, not a reference to a group.
		if (text[at - 1] === "\\") continue;
		found.push({
			name: match[1],
			expected,
			args:
				match[2] === undefined
					? 0
					: match[2]
							.split(",")
							.map((piece) => piece.trim())
							.filter(Boolean).length,
			at: locate(at),
			range: place({ start: at + 1, end: at + 1 + match[1].length }, locate),
		});
	}
}

// A part's value may be one reference or a collection of them, and the reader flattens either:
// `params: {@one; @two}` wants a group holding `params` at every reference in the list, so an
// entry without a key inherits the part of the collection it was written in.
function collect(node, context, part, text, locate, found) {
	for (const entry of node.entries) {
		const key = entry.key ? entry.key.text : undefined;
		const expected = key === undefined ? part : expectedOf(key, context);
		if (entry.value.kind === "map") {
			collect(entry.value, contextOf(key, context), expected, text, locate, found);
			continue;
		}
		referencesIn(entry.value, expected, text, locate, found);
	}
}

// A document's groups, in the order the file declares them, and every `@name` it writes.
function model(text) {
	const root = parse(text);
	const locate = locator(text);
	const section = root.entries.find(
		(entry) => entry.key && entry.key.text === "groups" && entry.value.kind === "map"
	);
	const groups = [];
	if (section) {
		for (const entry of section.value.entries) {
			if (!entry.key || !entry.key.text) continue;
			// A repeated name is one group: the one the first declaration wrote.
			if (groups.some((each) => each.name === entry.key.text)) continue;
			const body = entry.value.kind === "map" ? entry.value : undefined;
			groups.push({
				name: entry.key.text,
				key: place(entry.key, locate),
				range: { start: locate(entry.key.start), end: locate(entry.value.end) },
				kinds: body
					? body.entries.filter((each) => each.key).map((each) => each.key.text)
					: [],
				takes: takesOf(body),
			});
		}
	}
	const references = [];
	collect(root, { endpoint: false }, undefined, text, locate, references);
	return {
		groups,
		references,
		section: section
			? {
					key: place(section.key, locate),
					range: { start: locate(section.key.start), end: locate(section.value.end) },
				}
			: undefined,
	};
}

// ── The refusals the reader gives ───────────────────────────────────────────

function record(reference, code, message) {
	return {
		line: reference.range.start.line,
		character: reference.range.start.character,
		endCharacter: reference.range.end.character,
		severity: "error",
		code,
		message,
	};
}

// "an endpoint" rather than the reader's "a endpoint", and "a once", which is written with a vowel
// but said with a consonant: the same refusal, said as English.
const SAID_WITH_A_CONSONANT = ["once"];

function article(kind) {
	if (SAID_WITH_A_CONSONANT.includes(kind)) return "a";
	return /^[aeiou]/.test(kind) ? "an" : "a";
}

function argumentMessage(name, expected, given) {
	if (expected === 0) return `the group ${name} takes no arguments`;
	const plural = expected === 1 ? " argument" : " arguments";
	return `${name} takes ${expected}${plural}, and was given ${given}`;
}

// The problems a reference has, in the words src/services/document.ms refuses it with: a
// name no `groups:` declares, a group used as a fragment it does not hold, and an argument
// list that does not match the group's `takes`. A refusal is an error: the document is not
// a declaration the reader accepts.
function lint(text) {
	const found = model(text);
	const named = new Map(found.groups.map((group) => [group.name, group]));
	const out = [];
	for (const reference of found.references) {
		const group = named.get(reference.name);
		if (!group) {
			out.push(
				record(
					reference,
					"unknown-group",
					`the document uses a group it does not define: ${reference.name}`
				)
			);
			continue;
		}
		if (reference.expected && !group.kinds.includes(reference.expected)) {
			const holds = group.kinds.filter((kind) => kind !== "takes").join(" and ");
			out.push(
				record(
					reference,
					"wrong-kind",
					`${reference.name} holds ${holds || "nothing"}, and ${article(reference.expected)} ${reference.expected} was expected`
				)
			);
		}
		const expected = group.takes === undefined ? 0 : group.takes;
		if (reference.args !== expected) {
			out.push(
				record(
					reference,
					"arguments",
					argumentMessage(reference.name, expected, reference.args)
				)
			);
		}
	}
	return out;
}

module.exports = { parse, model, lint };
