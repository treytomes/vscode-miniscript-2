// The GRFON declaration as grfon.js reads it: the groups a `groups:` block declares, the
// name each `@name` writes, and the refusals src/services/document.ms gives a reference it
// cannot satisfy. Checked against the project's own service documents, which are
// declarations the reader accepts, so anything they earn is a false positive.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { model, lint } = require("../grfon.js");

const services = path.join(__dirname, "..", "..", "services");
const DOCUMENTS = ["openmeteo", "geocode", "ipwhois"];

// The documents live in the micro-expert checkout this extension sits in; a checkout of the
// extension on its own (CI) has none, so the checks that read them are skipped there.
const noServices = fs.existsSync(services) ? false : "no ../services beside the extension";

function service(name) {
	return fs.readFileSync(path.join(services, `${name}.grfon`), "utf8");
}

function linesOf(text) {
	// A checkout on Windows may hold the documents with CRLF endings.
	return text.split(/\r?\n/);
}

function at(text, line, word) {
	return { line, character: linesOf(text)[line].indexOf(word) };
}

test("the groups are the names the groups block declares, and nothing deeper", { skip: noServices }, () => {
	const text = service("openmeteo");
	const lines = linesOf(text);
	const found = model(text);
	const names = found.groups.map((group) => group.name);

	assert.ok(names.includes("placeFacts"), "a facts group is listed by its own name");
	assert.ok(names.includes("weather"), "an endpoint group is listed too");
	assert.ok(!names.includes("params"), "a group's own keys are not groups");

	const group = found.groups.find((each) => each.name === "placeFacts");
	assert.deepEqual(group.kinds, ["facts"]);
	assert.equal(
		lines[group.key.start.line].slice(group.key.start.character, group.key.end.character),
		"placeFacts"
	);
});

test("the groups section spans its name to its closing brace", { skip: noServices }, () => {
	const text = service("openmeteo");
	const lines = linesOf(text);
	const found = model(text);

	assert.equal(found.section.key.start.line, lines.indexOf("groups: {"));
	assert.equal(found.section.key.end.character, 6);
	assert.equal(lines[found.section.range.end.line].trim(), "}");
});

test("a reference points at its own name, not at the at sign", { skip: noServices }, () => {
	const text = service("openmeteo");
	const lines = linesOf(text);
	const found = model(text);
	const found2 = found.references.filter((reference) => reference.name === "placeFacts");

	assert.equal(found2.length, 2, "the file writes @placeFacts twice");
	for (const reference of found2) {
		assert.equal(
			lines[reference.range.start.line].slice(
				reference.range.start.character,
				reference.range.end.character
			),
			"placeFacts"
		);
		assert.equal(lines[reference.at.line][reference.at.character], "@");
	}
});

test("a use names the kind it expects, and a reply's use is a reply", { skip: noServices }, () => {
	const text = service("openmeteo");
	const found = model(text);
	const expected = new Map(
		found.references
			.filter((reference) => reference.expected)
			.map((reference) => [`${reference.name}:${reference.expected}`, reference])
	);

	assert.ok(expected.has("weather:endpoint"), "an endpoint's use is an endpoint");
	assert.ok(expected.has("weatherReply:reply"), "a reply's use is a reply");
});

test("the project's own documents are declarations the reader accepts", { skip: noServices }, () => {
	for (const name of DOCUMENTS) {
		assert.deepEqual(lint(service(name)), [], `${name}.grfon earns no squiggle`);
	}
});

test("a reference's expected kind is the part it is written in", () => {
	const text = [
		"groups: {",
		"  shape: {params: {{name: a}}}",
		"  predicate: {facts: {}}",
		"  oneOff: {once: {}}",
		"  hourly: {series: {}}",
		"  offered: {provides: {{name: b}}}",
		"}",
		"endpoints: {",
		"  one: {params: {@shape}; provides: {@offered}}",
		"  two: {reply: {facts: @predicate; once: @oneOff; series: @hourly}}",
		"}",
	].join("\n");

	assert.deepEqual(
		model(text).references.map((reference) => `${reference.name}:${reference.expected}`),
		[
			"shape:params",
			"offered:provides",
			"predicate:facts",
			"oneOff:once",
			"hourly:series",
		]
	);
	assert.deepEqual(lint(text), [], "each reference names a group that holds that part");
});

test("a part that names a group holding another part is the reader's refusal", () => {
	const text = [
		"groups: {",
		"  shape: {params: {{name: a}}}",
		"  predicate: {facts: {}}",
		"  oneOff: {once: {}}",
		"  hourly: {series: {}}",
		"}",
		"endpoints: {",
		"  one: {params: {@predicate}; provides: {@shape}}",
		"  two: {reply: {facts: @shape; once: @hourly; series: @oneOff}}",
		"}",
	].join("\n");

	assert.deepEqual(
		lint(text).map((each) => [each.code, each.message]),
		[
			["wrong-kind", "predicate holds facts, and a params was expected"],
			["wrong-kind", "shape holds params, and a provides was expected"],
			["wrong-kind", "shape holds params, and a facts was expected"],
			["wrong-kind", "hourly holds series, and a once was expected"],
			["wrong-kind", "oneOff holds once, and a series was expected"],
		]
	);
});

test("a reference to a group no groups block declares is the reader's refusal", () => {
	const text = [
		"groups: {",
		"  known: {params: {{name: a; type: text}}}",
		"}",
		"endpoints: {",
		"  one: {params: {@known; @mystery}}",
		"}",
	].join("\n");
	const [found] = lint(text);

	assert.equal(found.code, "unknown-group");
	assert.equal(found.severity, "error");
	assert.equal(found.message, "the document uses a group it does not define: mystery");
	assert.equal(found.line, 4);
	assert.equal(found.character, at(text, 4, "mystery").character);
	assert.equal(found.endCharacter, found.character + "mystery".length);
});

test("a use of a group that holds another kind is the reader's refusal", () => {
	const text = [
		"groups: {",
		"  shape: {params: {{name: a}}}",
		"  answer: {facts: {}; reply: {}}",
		"}",
		"endpoints: {",
		"  one: {reply: {use: @shape}}",
		"  two: {use: @answer}",
		"}",
	].join("\n");
	const found = lint(text);

	assert.deepEqual(
		found.map((each) => [each.code, each.message]),
		[
			["wrong-kind", "shape holds params, and a reply was expected"],
			["wrong-kind", "answer holds facts and reply, and an endpoint was expected"],
		]
	);
});

test("arguments are counted the way the reader counts them", () => {
	const text = [
		"groups: {",
		"  days: {takes: {most} params: {{name: days; max: <most>}}}",
		"  plain: {params: {{name: a}}}",
		"}",
		"endpoints: {",
		"  one: {params: {@days(1, 2); @days; @plain(1)}}",
		"}",
	].join("\n");

	assert.deepEqual(
		lint(text).map((each) => each.message),
		[
			"days takes 1 argument, and was given 2",
			"days takes 1 argument, and was given 0",
			"the group plain takes no arguments",
		]
	);
});

test("the clause lists are the reader's, and without them only references are reported", () => {
	const keys = {
		declaration: ["endpoints", "service"],
		endpoint: ["path", "reply"],
		reply: ["facts"],
	};
	const text = ["service: x", "endpoints: {one: {path: /x; reply: {facts: {}}}}"].join("\n");
	const bent = ["service: x", "servce: y", "endpoints: {one: {path: /x; reply: {factz: {}}}}"].join("\n");

	assert.deepEqual(lint(text, keys), [], "every clause is one its level has");
	assert.deepEqual(
		lint(bent, keys).map((each) => [each.code, each.message]),
		[
			["unknown-clause", "a declaration has no servce"],
			["unknown-clause", "a reply has no factz"],
		]
	);
	assert.deepEqual(lint(bent), [], "without the lists, a misspelt clause is not a reference");
});

test("an escaped, quoted or commented at sign is text, not a name", () => {
	const text = [
		"groups: {",
		"  known: {params: {{name: a}}}",
		"  // @commented names a group that does not exist.",
		"  other: {params: {\\@escaped; @known}; doc: ask @someone else}",
		"}",
	].join("\n");

	assert.deepEqual(lint(text), []);
	assert.deepEqual(
		model(text).references.map((reference) => reference.name),
		["known"]
	);
});

test("a group with arguments reports the count its takes names", () => {
	const text = [
		"groups: {",
		"  none: {params: {{name: a}}}",
		"  one: {takes: {most} params: {{name: a}}}",
		"  two: {takes: {a; b} params: {{name: a}}}",
		"  inline: {takes: most params: {{name: a}}}",
		"}",
	].join("\n");
	const groups = new Map(model(text).groups.map((group) => [group.name, group]));

	assert.equal(groups.get("none").takes, undefined);
	assert.equal(groups.get("one").takes, 1);
	assert.equal(groups.get("two").takes, 2);
	assert.equal(groups.get("inline").takes, 1);
});
