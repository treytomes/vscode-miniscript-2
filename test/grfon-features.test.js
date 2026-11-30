// grfon-features.js's wiring, through a stub `vscode`: Ctrl-click, Find All References, the
// Outline and the diagnostics. What a document means is grfon.js's, and is tested there; what
// is under test here is what the providers answer with it.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("module");

const opened = {
	collection: undefined,
	definition: undefined,
	references: undefined,
	outline: undefined,
	events: {},
};

function disposable() {
	return { dispose() {} };
}

const vscode = {
	DiagnosticSeverity: { Error: 0, Warning: 1 },
	Range: class {
		constructor(startLine, startCharacter, endLine, endCharacter) {
			this.start = { line: startLine, character: startCharacter };
			this.end = { line: endLine, character: endCharacter };
		}
	},
	Location: class {
		constructor(uri, range) {
			Object.assign(this, { uri, range });
		}
	},
	Diagnostic: class {
		constructor(range, message, severity) {
			Object.assign(this, { range, message, severity });
		}
	},
	DocumentSymbol: class {
		constructor(name, detail, kind, range, selectionRange) {
			Object.assign(this, { name, detail, kind, range, selectionRange });
			this.children = [];
		}
	},
	SymbolKind: { Namespace: 2, Object: 19 },
	languages: {
		createDiagnosticCollection: (name) => {
			opened.collection = {
				name,
				entries: new Map(),
				set(uri, found) {
					this.entries.set(uri.toString(), found);
				},
				delete(uri) {
					this.entries.delete(uri.toString());
				},
				dispose() {
					this.entries.clear();
				},
			};
			return opened.collection;
		},
		registerDefinitionProvider: (selector, provider) => {
			opened.definition = provider;
			return disposable();
		},
		registerReferenceProvider: (selector, provider) => {
			opened.references = provider;
			return disposable();
		},
		registerDocumentSymbolProvider: (selector, provider) => {
			opened.outline = provider;
			return disposable();
		},
	},
	workspace: {
		textDocuments: [],
		onDidOpenTextDocument: (handler) => {
			opened.events.open = handler;
			return disposable();
		},
		onDidChangeTextDocument: (handler) => {
			opened.events.change = handler;
			return disposable();
		},
		onDidSaveTextDocument: (handler) => {
			opened.events.save = handler;
			return disposable();
		},
		onDidCloseTextDocument: (handler) => {
			opened.events.close = handler;
			return disposable();
		},
	},
};

const load = Module._load;
Module._load = function (request, ...rest) {
	if (request === "vscode") return vscode;
	return load.call(this, request, ...rest);
};

const grfon = require("../grfon-features.js");

function activate(schema) {
	opened.events = {};
	grfon.register({ subscriptions: [] }, schema ? { schemaFor: () => schema } : {});
	return opened.collection;
}

function document(text) {
	const lines = () => text.split(/\r?\n/);
	return {
		languageId: "grfon",
		version: 1,
		uri: {
			scheme: "file",
			fsPath: "/work/example.grfon",
			toString: () => "file:///work/example.grfon",
		},
		getText: (range) =>
			range
				? lines()[range.start.line].slice(range.start.character, range.end.character)
				: text,
		lineAt: (number) => ({ text: lines()[number] }),
	};
}

const FIXTURE = fs.readFileSync(
	path.join(__dirname, "..", "e2e", "fixtures", "sample.grfon"),
	"utf8"
);

function line(text, word) {
	return text.split(/\r?\n/).findIndex((each) => each.includes(word));
}

function on(text, at, word) {
	const number = line(text, at);
	return { line: number, character: text.split(/\r?\n/)[number].indexOf(word) };
}

test("Ctrl-click on a reference opens the group's own name", () => {
	activate();
	const doc = document(FIXTURE);
	const position = on(FIXTURE, "use: @placeReply", "placeReply");

	const found = opened.definition.provideDefinition(doc, position);
	assert.ok(found, "a reference has a definition");
	assert.equal(found.uri.fsPath, "/work/example.grfon");
	assert.deepEqual(found.range.start, {
		line: line(FIXTURE, "placeReply: {"),
		character: 2,
	});
	assert.equal(doc.getText(found.range), "placeReply");

	const declaration = on(FIXTURE, "placeReply: {", "placeReply");
	assert.deepEqual(
		opened.definition.provideDefinition(doc, declaration).range.start,
		found.range.start,
		"the declaration is its own definition"
	);

	assert.equal(
		opened.definition.provideDefinition(doc, on(FIXTURE, "service:", "service")),
		undefined,
		"a name that is not a group has no definition"
	);
});

test("Find All References lists every place the name is written", () => {
	activate();
	const doc = document(FIXTURE);
	const position = on(FIXTURE, "use: @placeReply", "placeReply");

	const uses = opened.references.provideReferences(doc, position, { includeDeclaration: false });
	assert.equal(uses.length, 1);
	assert.equal(doc.getText(uses[0].range), "placeReply");

	const both = opened.references.provideReferences(doc, position, { includeDeclaration: true });
	assert.equal(both.length, 2);
	assert.deepEqual(both[0].range.start, {
		line: line(FIXTURE, "placeReply: {"),
		character: 2,
	});
	assert.equal(doc.getText(both[1].range), "placeReply", "the use itself is listed after the declaration");

	const facts = opened.references.provideReferences(
		doc,
		on(FIXTURE, "facts: @placeFacts", "placeFacts"),
		{ includeDeclaration: false }
	);
	assert.equal(facts.length, 1, "a reply's facts reference is a use of the group");
});

test("the Outline lists the groups under the groups block", () => {
	activate();
	const [root, ...rest] = opened.outline.provideDocumentSymbols(document(FIXTURE));

	assert.equal(root.name, "groups");
	assert.equal(root.detail, "4 groups");
	assert.equal(root.kind, vscode.SymbolKind.Namespace);
	assert.equal(rest.length, 0);

	assert.deepEqual(
		root.children.map((child) => child.name),
		["details", "windowDays", "placeFacts", "placeReply"]
	);
	assert.equal(root.children.find((child) => child.name === "windowDays").detail, "params");
	assert.equal(root.children.find((child) => child.name === "placeReply").detail, "reply");
	assert.deepEqual(
		root.children.map((child) => child.kind),
		[vscode.SymbolKind.Object, vscode.SymbolKind.Object, vscode.SymbolKind.Object, vscode.SymbolKind.Object]
	);
});

test("a reference the reader would refuse is squiggled where it is written", () => {
	const collection = activate();
	const text = [
		"groups: {",
		"  known: {params: {{name: a}}}",
		"}",
		"endpoints: {",
		"  one: {params: {@known; @mystery}}",
		"}",
	].join("\n");
	const doc = document(text);

	opened.events.open(doc);
	const [found] = collection.entries.get(doc.uri.toString());
	assert.equal(found.message, "the document uses a group it does not define: mystery");
	assert.equal(found.code, "unknown-group");
	assert.equal(found.source, "grfon");
	assert.equal(found.severity, vscode.DiagnosticSeverity.Error);
	assert.equal(found.range.start.character, "  one: {params: {@known; @".length);

	const accepted = document("groups: {\n  known: {params: {{name: a}}}\n}");
	opened.events.open(accepted);
	assert.deepEqual(collection.entries.get(accepted.uri.toString()), []);
});

test("a clause the reader does not have is squiggled where it is written", () => {
	// The lists are the reader's, so what a test hands in is a schema, not a copy of them: the
	// squiggles over the real lists are put to the reader in grfon-reader.test.js.
	const schema = {
		declaration: ["endpoints", "service"],
		endpoint: ["path", "reply"],
		reply: ["facts"],
	};
	const text = [
		"endpoints: {",
		"  one: {path: /x; reply: {requrie: {city}; facts: {}}}",
		"}",
	].join("\n");
	const collection = activate(schema);
	const doc = document(text);

	opened.events.open(doc);
	const [found] = collection.entries.get(doc.uri.toString());
	assert.equal(found.code, "unknown-clause");
	assert.equal(found.message, "a reply has no requrie");
	assert.equal(found.source, "grfon");
	assert.equal(found.severity, vscode.DiagnosticSeverity.Error);
	assert.equal(doc.getText(found.range), "requrie");

	// A folder where the reader cannot be asked keeps to the references, and says nothing about a
	// clause it has no list for.
	const quiet = activate();
	const other = document(text);
	opened.events.open(other);
	assert.deepEqual(quiet.entries.get(other.uri.toString()), []);
});
