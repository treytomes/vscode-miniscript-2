// grfon.js's refusals put to the reader that writes them: src/services/document.ms, run over every
// ../services/*.grfon - and over the fixture in this folder, which holds a part no service document
// puts beside a group of the same arity - and over each document bent one broken reference at a
// time. A squiggle on a document the reader accepts would teach a reader to ignore the squiggles,
// and a document the reader refuses with nothing said is one that fails at load with the editor
// silent. The rules are the reader's, so a squiggle that drifts from them fails here.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { model, lint } = require("../grfon.js");

const extension = path.join(__dirname, "..");
const root = path.join(extension, "..");
const documents = path.join(root, "services");
const declaration = path.join(root, "src", "services", "document.ms");
const asker = path.join(__dirname, "grfon-reader.ms");

// ── Finding the interpreter ─────────────────────────────────────────────────

// The interpreter, found the way extension.js finds it: MINISCRIPT_EXE_PATH from the project's
// .env, then the same name in the environment, then `miniscript` on PATH. The extension's first
// step is a VS Code setting, which a Node process cannot read, and its second names a path that
// has to exist rather than falling through to the next one - so a .env naming an interpreter that
// is not there is reported here rather than quietly skipped.
function envPath(dir, key) {
	let text;
	try {
		text = fs.readFileSync(path.join(dir, ".env"), "utf8");
	} catch {
		return undefined;
	}
	for (const rawLine of text.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line || line.startsWith("#")) continue;
		const equals = line.indexOf("=");
		if (equals < 0) continue;
		if (line.slice(0, equals).trim() !== key) continue;
		let value = line.slice(equals + 1).trim();
		if (
			value.length >= 2 &&
			((value.startsWith('"') && value.endsWith('"')) ||
				(value.startsWith("'") && value.endsWith("'")))
		) {
			value = value.slice(1, -1);
		}
		return value || undefined;
	}
	return undefined;
}

function onPath(name) {
	const dirs = String(process.env.PATH || "")
		.split(path.delimiter)
		.filter(Boolean);
	const candidates =
		process.platform === "win32" ? [`${name}.exe`, `${name}.cmd`, `${name}.bat`, name] : [name];
	for (const dir of dirs) {
		for (const candidate of candidates) {
			const full = path.join(dir, candidate);
			try {
				if (fs.statSync(full).isFile()) return full;
			} catch {
				// Not in this directory; keep looking.
			}
		}
	}
	return undefined;
}

// The command to ask, a reason a configured one is not there, or neither when nothing names one.
function interpreterFor() {
	const named = envPath(root, "MINISCRIPT_EXE_PATH") || process.env.MINISCRIPT_EXE_PATH;
	if (named) {
		const resolved = path.resolve(root, named);
		if (fs.existsSync(resolved)) return { command: resolved };
		return { missing: "MINISCRIPT_EXE_PATH names an interpreter that does not exist" };
	}
	const found = onPath("miniscript");
	return found ? { command: found } : {};
}

// ── Asking the reader ───────────────────────────────────────────────────────

// The reader's answer per text: its refusal's reason, or an empty string when it resolves. One
// process for all of them, since the reader loads each document from a file the way it does for
// the program: the documents are written where they can be read and named on its command line.
function reader(command, texts) {
	const folder = fs.mkdtempSync(path.join(os.tmpdir(), "grfon-reader-"));
	try {
		const files = texts.map((text, index) => {
			const file = path.join(folder, `document-${index}.grfon`);
			fs.writeFileSync(file, text);
			return file;
		});
		let said = "";
		try {
			said = execFileSync(command, [asker, ...files], { cwd: root, encoding: "utf8" });
		} catch (error) {
			assert.fail(`the reader could not be asked: ${error.message}`);
		}
		const answers = new Map();
		for (const line of said.split("\n")) {
			if (line.trim() === "") continue;
			const [verdict, file, ...rest] = line.split("\t");
			answers.set(file, verdict === "ok" ? "" : rest.join("\t"));
		}
		return files.map((file) => {
			const answer = answers.get(file);
			assert.notEqual(answer, undefined, `the reader answered for ${path.basename(file)}: ${said}`);
			return answer;
		});
	} finally {
		fs.rmSync(folder, { recursive: true, force: true });
	}
}

// ── Bending a document, one reference at a time ─────────────────────────────

function absolute(text) {
	const starts = [0];
	for (let i = 0; i < text.length; i += 1) if (text[i] === "\n") starts.push(i + 1);
	return (loc) => starts[loc.line] + loc.character;
}

// The text with one span replaced, which for an empty span is the text with something put there.
function cutting(text, range, replacement) {
	const at = absolute(text);
	return text.slice(0, at(range.start)) + replacement + text.slice(at(range.end));
}

// A reference outside the groups block: inside a group body the reader has refusals of its own
// that the editor does not squiggle - a group with arguments cannot use another group - so a
// document bent there would compare two different sentences rather than the same rule.
function atUse(found, reference) {
	if (!found.section) return true;
	const end = found.section.range.end;
	const at = reference.at;
	return at.line > end.line || (at.line === end.line && at.character >= end.character);
}

// How many arguments a group takes: the reader's own reading of an absent takes.
function takesOf(group) {
	return group.takes === undefined ? 0 : group.takes;
}

// The corpus: the service documents, then the fixture here. Its two groups take the same two
// arguments and only one of them holds provides, which is the pair a provides use is bent with -
// no service document has one, so without it the reader's provides rule would be compared nowhere.
const FIXTURES = ["provides.grfon"];

function corpus() {
	const service = fs
		.readdirSync(documents)
		.filter((file) => file.endsWith(".grfon"))
		.sort()
		.map((file) => ({ name: file, text: fs.readFileSync(path.join(documents, file), "utf8") }));
	const fixtures = FIXTURES.map((file) => ({
		name: `test/${file}`,
		text: fs.readFileSync(path.join(__dirname, file), "utf8"),
	}));
	return [...service, ...fixtures];
}

// The corpus and its bent copies, each with the squiggle codes grfon.js should report and the
// group names the reader's own sentence should mention.
function cases() {
	const out = [];
	for (const { name, text } of corpus()) {
		const found = model(text);
		const named = new Map(found.groups.map((group) => [group.name, group]));
		out.push({ what: name, text, codes: [], names: [] });

		// A group nobody declares: its declaration is renamed and every use of it is left alone.
		const used = found.groups.find((group) =>
			found.references.some((reference) => reference.name === group.name)
		);
		if (used) {
			const renamed = `${used.name}Gone`;
			out.push({
				what: `${name}: ${used.name} declared as ${renamed}`,
				text: cutting(text, used.key, renamed),
				codes: ["unknown-group"],
				// The reader names the use it cannot find a group for, not the declaration.
				names: [used.name],
			});
		}

		// A group holding another part: once for each part the document asks for at a use, so the
		// reader's rule is compared for params, facts, once, series, provides and reply alike and
		// not only for the first kind the file happens to write.
		const wanted = [
			...new Set(
				found.references
					.filter((reference) => reference.expected && atUse(found, reference))
					.map((reference) => reference.expected)
			),
		];
		for (const kind of wanted) {
			const target = found.references.find(
				(reference) =>
					reference.expected === kind &&
					atUse(found, reference) &&
					named.has(reference.name) &&
					takesOf(named.get(reference.name)) === reference.args
			);
			if (!target) continue;
			// The same number of arguments, so the only thing the reader has to object to is the
			// part: a group that took a different count would be refused for that instead.
			const other = found.groups.find(
				(group) =>
					group.name !== target.name &&
					takesOf(group) === target.args &&
					!group.kinds.includes(kind) &&
					group.kinds.some((each) => each !== "takes")
			);
			if (!other) continue;
			out.push({
				what: `${name}: ${other.name} used where a ${kind} belongs`,
				text: cutting(text, target.range, other.name),
				codes: ["wrong-kind"],
				names: [other.name],
				expected: kind,
			});
		}

		// Arguments a group does not take, and one too many for a group that does.
		const plain = found.references.find(
			(reference) =>
				reference.args === 0 &&
				named.has(reference.name) &&
				(named.get(reference.name).takes === undefined || named.get(reference.name).takes === 0) &&
				atUse(found, reference)
		);
		if (plain) {
			const range = { start: plain.range.end, end: plain.range.end };
			out.push({
				what: `${name}: ${plain.name} given an argument it takes none of`,
				text: cutting(text, range, "(1)"),
				codes: ["arguments"],
				names: [plain.name],
				said: "takes no arguments",
			});
		}
		const counted = found.references.find((reference) => {
			const group = named.get(reference.name);
			return group && reference.args > 0 && group.takes === reference.args && atUse(found, reference);
		});
		if (counted) {
			const close = text.indexOf(")", absolute(text)(counted.range.end));
			if (close !== -1) {
				out.push({
					what: `${name}: ${counted.name} given one argument too many`,
					text: text.slice(0, close) + ", 0" + text.slice(close),
					codes: ["arguments"],
					names: [counted.name],
					said: "was given",
				});
			}
		}
	}
	return out;
}

// ── The agreement ───────────────────────────────────────────────────────────

test("every squiggle on a service document says what the reader says", (t) => {
	if (!fs.existsSync(declaration) || !fs.existsSync(documents)) {
		t.skip("no ../src/services/document.ms or ../services beside the extension");
		return;
	}
	const located = interpreterFor();
	if (located.missing) assert.fail(located.missing);
	if (!located.command) {
		t.skip("no MINISCRIPT_EXE_PATH and no miniscript on PATH");
		return;
	}

	const found = cases();
	const answers = reader(located.command, found.map((each) => each.text));

	found.forEach((each, index) => {
		const why = answers[index];
		const problems = lint(each.text);
		const codes = [...new Set(problems.map((problem) => problem.code))].sort();

		assert.deepEqual(codes, each.codes.slice().sort(), `${each.what}: codes`);
		if (each.codes.length === 0) {
			assert.equal(why, "", `${each.what} is a document the reader accepts`);
			return;
		}

		assert.notEqual(why, "", `${each.what} is a document the reader refuses`);
		for (const name of each.names) {
			assert.ok(why.includes(name), `${each.what}: the reader names ${name}: ${why}`);
		}
		if (each.expected) {
			assert.ok(
				why.includes(`${each.expected} was expected`),
				`${each.what}: the reader asks for a ${each.expected}: ${why}`
			);
		}
		if (each.said) {
			assert.ok(why.includes(each.said), `${each.what}: the reader says "${each.said}": ${why}`);
		}
	});

	// The corpus is clean, so the refusals above are the only place the two can disagree: every
	// code is exercised, and every part the documents ask for at a use is bent into a group that
	// holds another, or a rule the reader keeps would be compared nowhere.
	const codes = new Set(found.flatMap((each) => each.codes));
	for (const code of ["unknown-group", "wrong-kind", "arguments"]) {
		assert.ok(codes.has(code), `a document was bent into ${code}`);
	}
	const bent = new Set(found.map((each) => each.expected).filter(Boolean));
	for (const kind of ["params", "facts", "once", "series", "provides", "reply", "endpoint"]) {
		assert.ok(bent.has(kind), `a use of a ${kind} was bent into a group that does not hold it`);
	}
	assert.ok(
		found.length > fs.readdirSync(documents).filter((file) => file.endsWith(".grfon")).length,
		"the corpus is measured beside bent copies of it"
	);
});
