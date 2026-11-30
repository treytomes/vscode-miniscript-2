// A notebook as Markdown: the cells read from a .msnb, the editor's output items turned
// into records, the document those make, and the command-line export against the real
// interpreter.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { readCells, outputsOf, toMarkdown } = require("../notebook-markdown");
const { exportNotebook, projectFor, parseArgs, answerer } = require("../export-notebook");

const root = path.resolve(__dirname, "../..");
const interpreter = [
	process.env.MINISCRIPT_EXE_PATH,
	path.join(root, "3rd-party/miniscript-win/miniscript.exe"),
	path.join(root, "3rd-party/miniscript-linux/miniscript"),
	path.join(root, "3rd-party/miniscript-mac/miniscript"),
]
	.filter(Boolean)
	.find((candidate) => fs.existsSync(candidate));
const skip = interpreter ? false : "no MiniScript interpreter in ../3rd-party and no MINISCRIPT_EXE_PATH";

function scratch(t) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "msnb-export-"));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	return dir;
}

test("a notebook's cells are read the way the editor opens them", () => {
	const cells = readCells(
		JSON.stringify({
			version: 1,
			cells: [
				{ kind: "markdown", source: "# Title" },
				{ kind: "code", source: 'print "a"' },
				{ cell_type: "markdown", source: ["one ", "line"] },
			],
		})
	);
	assert.deepEqual(cells, [
		{ kind: "markdown", source: "# Title" },
		{ kind: "code", source: 'print "a"' },
		{ kind: "markdown", source: "one line" },
	]);
	assert.deepEqual(readCells("  "), []);
	assert.throws(() => readCells("{"), /Not a MiniScript notebook/);
	assert.throws(() => readCells("{}"), /it has no cells/);
});

test("the editor's output items become output records", () => {
	const bytes = (text) => new TextEncoder().encode(text);
	const outputs = outputsOf([
		{ mime: "application/vnd.code.notebook.stdout", data: bytes("hi\n") },
		{ mime: "text/markdown", data: bytes("```mermaid\nflowchart TD\n```") },
		{ mime: "image/svg+xml", data: bytes("<svg/>") },
		{
			mime: "application/vnd.code.notebook.error",
			data: bytes(JSON.stringify({ name: "Error", message: "Runtime Error: nope", stack: "" })),
		},
		{ mime: "application/x-unknown", data: bytes("skipped") },
	]);
	assert.deepEqual(outputs, [
		{ type: "stdout", text: "hi\n" },
		{ type: "draw", mime: "text/markdown", text: "```mermaid\nflowchart TD\n```" },
		{ type: "draw", mime: "image/svg+xml", text: "<svg/>" },
		{ type: "error", text: "Runtime Error: nope" },
	]);
});

test("the document holds each cell's code and what it put out", () => {
	const { markdown, files } = toMarkdown(
		[
			{ kind: "markdown", source: "# Title\r\n\r\nWords." },
			{ kind: "code", source: "", outputs: [] },
			{
				kind: "code",
				source: 'print "a"\r\nprint "b"\r\n',
				outputs: [
					{ type: "stdout", text: "a\n" },
					{ type: "stdout", text: "b\n" },
				],
			},
			{ kind: "code", source: "x = 1", outputs: [] },
			{
				kind: "code",
				source: 'notebook.mermaid("x")\nnoSuch',
				outputs: [
					{ type: "draw", mime: "text/markdown", text: "```mermaid\nx\n```" },
					{ type: "draw", mime: "image/svg+xml", text: "<svg/>" },
					{ type: "error", text: "Runtime Error: nope" },
				],
			},
		],
		{ name: "my notes" }
	);
	assert.equal(
		markdown,
		[
			"# Title\n\nWords.",
			'```miniscript\nprint "a"\nprint "b"\n```',
			"```text\na\nb\n```",
			"```miniscript\nx = 1\n```",
			'```miniscript\nnotebook.mermaid("x")\nnoSuch\n```',
			"```mermaid\nx\n```",
			"![Figure 1](my%20notes-1.svg)",
			"**Error:**\n\n```text\nRuntime Error: nope\n```",
		].join("\n\n") + "\n"
	);
	assert.deepEqual(files, [{ name: "my notes-1.svg", text: "<svg/>" }]);
});

test("a cell holding a fence is fenced by a longer one", () => {
	const { markdown } = toMarkdown([
		{ kind: "code", source: 'print "```mermaid"', outputs: [{ type: "stdout", text: "````\n" }] },
	]);
	assert.equal(markdown, '````miniscript\nprint "```mermaid"\n````\n\n`````text\n````\n`````\n');
});

test("the project is the nearest folder above the notebook with a .env", (t) => {
	const dir = scratch(t);
	const nested = path.join(dir, "notes", "deep");
	fs.mkdirSync(nested, { recursive: true });
	fs.writeFileSync(path.join(dir, ".env"), "X=1\n");
	assert.equal(projectFor(nested), dir);
	assert.deepEqual(parseArgs(["a.msnb", "--interpreter", "ms", "b.md", "--answer", "x", "--answer", ""]), {
		positional: ["a.msnb", "b.md"],
		answers: ["x", ""],
		interpreter: "ms",
	});
	assert.throws(() => parseArgs(["--project"]), /needs a value/);
});

test("an exported notebook runs every cell and writes its outputs beside it", { skip }, async (t) => {
	const dir = scratch(t);
	const notebook = path.join(dir, "demo.msnb");
	fs.writeFileSync(
		notebook,
		JSON.stringify({
			version: 1,
			cells: [
				{ kind: "markdown", source: "# Demo" },
				{ kind: "code", source: 'm = {\n\t"a": 1,\n\n\t"b": 2,\n}\nprint m.len' },
				{ kind: "code", source: "noSuch" },
				{ kind: "code", source: 'notebook.svg("<svg/>")\nprint m.a + m.b' },
				{ kind: "code", source: 'w = input("Word: ")\nprint w.upper' },
			],
		})
	);

	const lines = [];
	const { written, failed } = await exportNotebook({
		notebook,
		interpreter,
		project: root,
		onInput: answerer(["walt"], { interactive: false }),
		log: (line) => lines.push(line),
	});
	assert.equal(failed, 1, "the failing cell is counted, and the run went on past it");
	assert.deepEqual(lines, ["cell 2: ok", "cell 3: failed", "cell 4: ok", "cell 5: ok"]);
	assert.deepEqual(written, [path.join(dir, "demo.md"), path.join(dir, "demo-1.svg")]);

	const markdown = fs.readFileSync(path.join(dir, "demo.md"), "utf8");
	assert.match(markdown, /^# Demo\n\n```miniscript\nm = \{/);
	assert.match(markdown, /```text\n2\n```/);
	assert.match(markdown, /\*\*Error:\*\*\n\n```text\nRuntime Error: Undefined Identifier/);
	assert.match(markdown, /```text\n3\n```\n\n!\[Figure 1\]\(demo-1\.svg\)\n\n/);
	assert.match(markdown, /```text\nWord: walt\nWALT\n```\n$/);
	assert.equal(fs.readFileSync(path.join(dir, "demo-1.svg"), "utf8"), "<svg/>");
});
