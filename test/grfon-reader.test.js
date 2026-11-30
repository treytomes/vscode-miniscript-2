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
const { readEnvValue, findOnPath } = require("../interpreter.js");
const { model, lint } = require("../grfon.js");

const extension = path.join(__dirname, "..");
const root = path.join(extension, "..");
const documents = path.join(root, "services");
const declaration = path.join(root, "src", "services", "document.ms");
const asker = path.join(__dirname, "grfon-reader.ms");

// ── Finding the interpreter ─────────────────────────────────────────────────

// MINISCRIPT_EXE_PATH from the project's .env, through the same helper extension.js reads it with,
// then the name in the environment, which is what the notebook and testing suites honour, then
// `miniscript` on PATH. The extension's first look is a VS Code setting a Node process cannot
// read; its second is reported here rather than quietly skipped, so a .env naming an interpreter
// that is not there fails instead of leaving this check silent.
function interpreterFor() {
	const named = readEnvValue(root, "MINISCRIPT_EXE_PATH") || process.env.MINISCRIPT_EXE_PATH;
	if (named) {
		const resolved = path.resolve(root, named);
		if (fs.existsSync(resolved)) return { command: resolved };
		return { missing: "MINISCRIPT_EXE_PATH names an interpreter that does not exist" };
	}
	const found = findOnPath("miniscript");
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
		// The interpreter ends its lines with CRLF on Windows.
		for (const line of said.split(/\r?\n/)) {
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

// The text with one span replaced, and the text with something put at an offset.
function cutting(text, range, replacement) {
	const at = absolute(text);
	return text.slice(0, at(range.start)) + replacement + text.slice(at(range.end));
}

function putting(text, offset, addition) {
	return text.slice(0, offset) + addition + text.slice(offset);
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

// The corpus: the service documents, then the fixture in this folder, whose two groups take the
// same two arguments and only one of them holds provides - the pair a provides use is bent with.
// No service document has one, so without it the reader's provides rule is compared nowhere.
function corpus() {
	const service = fs
		.readdirSync(documents)
		.filter((file) => file.endsWith(".grfon"))
		.sort()
		.map((file) => ({ name: file, text: fs.readFileSync(path.join(documents, file), "utf8") }));
	const fixture = fs.readFileSync(path.join(__dirname, "provides.grfon"), "utf8");
	return [...service, { name: "test/provides.grfon", text: fixture }];
}

// The corpus and its bent copies, each with the squiggle codes grfon.js should report, the group
// names the reader's own sentence should mention, and what else it should say about the reason.
function cases() {
	const out = [];
	for (const { name, text } of corpus()) {
		const found = model(text);
		const named = new Map(found.groups.map((group) => [group.name, group]));
		// The references a document can be bent at, and the ones of those that ask for a part.
		const outside = found.references.filter((reference) => atUse(found, reference));
		const uses = outside.filter((reference) => reference.expected);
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
		for (const kind of new Set(uses.map((reference) => reference.expected))) {
			const target = uses.find(
				(reference) =>
					reference.expected === kind &&
					named.has(reference.name) &&
					(named.get(reference.name).takes || 0) === reference.args
			);
			if (!target) continue;
			// The same number of arguments, so the only thing the reader has to object to is the
			// part: a group that took a different count would be refused for that instead.
			const other = found.groups.find(
				(group) =>
					group.name !== target.name &&
					(group.takes || 0) === target.args &&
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
		const plain = outside.find((reference) => {
			const group = named.get(reference.name);
			return group && reference.args === 0 && (group.takes || 0) === 0;
		});
		if (plain) {
			out.push({
				what: `${name}: ${plain.name} given an argument it takes none of`,
				text: putting(text, absolute(text)(plain.range.end), "(1)"),
				codes: ["arguments"],
				names: [plain.name],
				said: "takes no arguments",
			});
		}
		const counted = outside.find((reference) => {
			const group = named.get(reference.name);
			return group && reference.args > 0 && group.takes === reference.args;
		});
		// One more argument goes inside the argument list, before the parenthesis that closes it.
		const close = counted ? text.indexOf(")", absolute(text)(counted.range.end)) : -1;
		if (counted && close !== -1) {
			out.push({
				what: `${name}: ${counted.name} given one argument too many`,
				text: putting(text, close, ", 0"),
				codes: ["arguments"],
				names: [counted.name],
				said: "was given",
			});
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
});

// ── The clauses, level by level ─────────────────────────────────────────────
// The clause lists are the reader's own page (src/services/describe.ms), parsed by grfon-schema.js,
// so none of them is written a second time here. Every level the page names is bent once - a clause
// misspelt in a document written for it - and both the reader and the squiggle have to name that
// clause. The last check is the coverage: a level the reader gains fails here until it has a case,
// so the comparison stays whole rather than reaching the levels that were easy.
const schema = require("../grfon-schema.js");

const BENT = [
	{
		level: "declaration",
		clause: "servce",
		text: "endpoints: {a: {path: /x; reply: {facts: {}}}}\nservce: x",
	},
	{
		level: "group",
		clause: "paramz",
		text: "groups: {g: {paramz: {}}}\nendpoints: {a: {path: /x; reply: {facts: {}}}}",
	},
	{
		level: "endpoint",
		clause: "pth",
		text: "endpoints: {a: {pth: /x; reply: {facts: {}}}}",
	},
	{
		level: "reply",
		clause: "factz",
		text: "endpoints: {a: {path: /x; reply: {factz: {}}}}",
	},
	{
		level: "refuse",
		clause: "mesage",
		text: "endpoints: {a: {path: /x; reply: {facts: {}; refuse: {when: error; is: 1; mesage: reason}}}}",
	},
	{
		level: "subject",
		clause: "jin",
		text: "endpoints: {a: {path: /x; reply: {facts: {}; subject: {name: p; from: {x}; jin: /}}}}",
	},
	{
		level: "label",
		clause: "namez",
		text: "endpoints: {a: {path: /x; reply: {facts: {}; label: {namez: {a}}}}}",
	},
	{
		level: "series",
		clause: "knd",
		text: "endpoints: {a: {path: /x; reply: {series: {path: $.h; knd: hour}}}}",
	},
	{
		level: "each",
		clause: "az",
		text: "endpoints: {a: {path: /x; reply: {facts: {}; each: {path: $.x; az: y}}}}",
	},
	{
		level: "provides",
		clause: "abot",
		text:
			"endpoints: {a: {path: /x; reply: {facts: {{has-x; ?p; $.x}}}; " +
			"provides: {{fact: {has-x; ?p; ?v}; abot: ?p}}}}",
	},
	{
		level: "param",
		clause: "dc",
		text: "endpoints: {a: {path: /x; params: {{name: q; type: text; dc: doc}}; reply: {facts: {}}}}",
	},
	{
		level: "annotation",
		clause: "confidance",
		text: "endpoints: {a: {path: /x; reply: {facts: {{has-x; ?p; $.x; {at: $.t; confidance: 50}}}}}}",
	},
	{
		level: "span",
		clause: "ore",
		text: "endpoints: {a: {path: /x; reply: {facts: {{has-x; ?p; $.x; {at: {span: {?a; ?b}; ore: ?a}}}}}}}",
	},
];

// Where a word is: the line and column of its first letter, which is where a squiggle starts.
function where(text, word) {
	const before = text.slice(0, text.indexOf(word)).split("\n");
	return { line: before.length - 1, character: before[before.length - 1].length };
}

test("every clause a level does not have is squiggled where the reader refuses it", (t) => {
	const probe = path.join(root, "src", "services", "describe.ms");
	if (!fs.existsSync(declaration) || !fs.existsSync(probe)) {
		t.skip("no ../src/services beside the extension");
		return;
	}
	const located = interpreterFor();
	if (located.missing) assert.fail(located.missing);
	if (!located.command) {
		t.skip("no MINISCRIPT_EXE_PATH and no miniscript on PATH");
		return;
	}

	const keys = schema.read(root, located.command);
	assert.ok(keys, "the reader's own page was read as its clause lists");
	// A clause a list kept by hand would miss: the endpoint's own key variable, which the reader
	// reads and the extension has no other reason to know about.
	assert.ok(keys.endpoint.includes("keyEnv"), "the lists are the reader's, keyEnv included");

	// Nothing to say about the documents the reader accepts: with the walk against real nesting -
	// groups holding endpoint and reply fragments, series, once, provides - the lists find no
	// clause to object to.
	for (const file of fs.readdirSync(documents).filter((each) => each.endsWith(".grfon"))) {
		const text = fs.readFileSync(path.join(documents, file), "utf8");
		assert.deepEqual(lint(text, keys), [], `${file}: the reader's own lists find nothing to say`);
	}

	const answers = reader(located.command, BENT.map((each) => each.text));
	BENT.forEach((each, index) => {
		const why = answers[index];
		assert.ok(why.includes(each.clause), `${each.level}: the reader names ${each.clause}: ${why}`);

		const found = lint(each.text, keys).filter((problem) => problem.code === "unknown-clause");
		assert.equal(found.length, 1, `${each.level}: one clause is squiggled: ${JSON.stringify(found)}`);
		assert.equal(found[0].level, each.level, `${each.level}: the squiggle is on that level`);
		assert.ok(found[0].message.includes(each.clause), `${each.level}: and names the clause`);

		const spot = where(each.text, each.clause);
		assert.equal(found[0].line, spot.line, `${each.level}: on the clause's line`);
		assert.equal(found[0].character, spot.character, `${each.level}: at its first letter`);
	});

	assert.deepEqual(
		BENT.map((each) => each.level).sort(),
		Object.keys(keys).sort(),
		"every level the reader names has a case here"
	);
});
