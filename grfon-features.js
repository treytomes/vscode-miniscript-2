// grfon-features.js — the VS Code side of grfon.js for a .grfon declaration: Go to
// Definition (Ctrl-click) and Find All References on a group's name, the Outline of the
// groups the document declares, and a squiggle on each reference or clause the reader would
// refuse. grfon.js reads the document; this file only turns its records into what the providers
// and the DiagnosticCollection take, and asks for the reader's clause lists once per folder.

const vscode = require("vscode");
const { lint, model } = require("./grfon");

// A declaration is a file; a document with no file yet is still one being written.
const SELECTOR = [
	{ language: "grfon", scheme: "file" },
	{ language: "grfon", scheme: "untitled" },
];

const SEVERITY = {
	error: vscode.DiagnosticSeverity.Error,
	warning: vscode.DiagnosticSeverity.Warning,
};

// How long typing settles before a document is checked again.
const DEBOUNCE = 250;

function rangeOf(span) {
	return new vscode.Range(
		span.start.line,
		span.start.character,
		span.end.line,
		span.end.character
	);
}

// A name is on one line, so the cursor's line has to match and its column has to fall in the
// name's span. The end column counts, since a cursor placed after the last letter still
// names it.
function onName(span, position) {
	return (
		position.line === span.start.line &&
		position.character >= span.start.character &&
		position.character <= span.end.character
	);
}

// The group the cursor names: the name of a `@name` it sits on, or the name of a group in
// `groups:` itself.
function nameAt(found, position) {
	const reference = found.references.find((each) => onName(each.range, position));
	if (reference) return reference.name;
	const group = found.groups.find((each) => onName(each.key, position));
	return group ? group.name : undefined;
}

// Ctrl-click on a reference opens the group's own name in `groups:`; on a group's name it
// opens the name itself, which is where an editor expects to land.
function definition(document, position) {
	const found = model(document.getText());
	const name = nameAt(found, position);
	const group = name === undefined ? undefined : found.groups.find((each) => each.name === name);
	return group ? new vscode.Location(document.uri, rangeOf(group.key)) : undefined;
}

// Every place the name under the cursor is written: each `@name` in the file, and the
// declaration when the editor asked for it too. A reference with no group is not a name
// this file defines, so it lists nothing.
function references(document, position, includeDeclaration) {
	const found = model(document.getText());
	const name = nameAt(found, position);
	if (name === undefined) return [];
	const group = found.groups.find((each) => each.name === name);
	if (!group) return [];
	const locations = [];
	if (includeDeclaration) locations.push(new vscode.Location(document.uri, rangeOf(group.key)));
	for (const reference of found.references) {
		if (reference.name !== name) continue;
		locations.push(new vscode.Location(document.uri, rangeOf(reference.range)));
	}
	return locations;
}

// What a group holds, beside its name in the Outline: the fragments it is made of. A group
// with only arguments says so.
function detailOf(group) {
	const kinds = group.kinds.filter((kind) => kind !== "takes");
	if (kinds.length) return kinds.join(", ");
	return group.takes === undefined ? "group" : "arguments only";
}

// The groups of the document, under the `groups:` they sit in, so the Outline opens on the
// names a declaration offers rather than on its one-line header fields.
function outline(document) {
	const found = model(document.getText());
	if (!found.section) return [];
	const count = found.groups.length;
	const root = new vscode.DocumentSymbol(
		"groups",
		count === 1 ? "1 group" : `${count} groups`,
		vscode.SymbolKind.Namespace,
		rangeOf(found.section.range),
		rangeOf(found.section.key)
	);
	for (const group of found.groups) {
		root.children.push(
			new vscode.DocumentSymbol(
				group.name,
				detailOf(group),
				vscode.SymbolKind.Object,
				rangeOf(group.range),
				rangeOf(group.key)
			)
		);
	}
	return [root];
}

// A refusal is one line of text; a Diagnostic wants a range and a severity.
function toDiagnostic(found) {
	const range = new vscode.Range(
		found.line,
		found.character,
		found.line,
		found.endCharacter
	);
	const diagnostic = new vscode.Diagnostic(
		range,
		found.message,
		SEVERITY[found.severity] ?? SEVERITY.warning
	);
	diagnostic.code = found.code;
	diagnostic.source = "grfon";
	return diagnostic;
}

// `schemaFor(uri)` answers the reader's clause lists for a document, or undefined where the reader
// is not in the folder; without it, only references are squiggled.
function register(context, options = {}) {
	const schemaFor = options.schemaFor;
	const diagnostics = vscode.languages.createDiagnosticCollection("grfon");
	const timers = new Map();

	function watched(document) {
		return (
			document.languageId === "grfon" &&
			SELECTOR.some((selector) => selector.scheme === document.uri.scheme)
		);
	}

	// Reading a declaration is the parse alone, so a check needs no file and no workspace; the
	// clause lists are the one thing asked of the reader, and a reader that cannot be asked is no
	// clause squiggles rather than a broken editor.
	function check(document) {
		if (!watched(document)) return;
		let schema;
		try {
			schema = schemaFor ? schemaFor(document.uri) : undefined;
		} catch {
			schema = undefined;
		}
		diagnostics.set(document.uri, lint(document.getText(), schema).map(toDiagnostic));
	}

	function later(document) {
		if (!watched(document)) return;
		const key = document.uri.toString();
		const timer = timers.get(key);
		if (timer) clearTimeout(timer);
		timers.set(
			key,
			setTimeout(() => {
				timers.delete(key);
				check(document);
			}, DEBOUNCE)
		);
	}

	function forget(uri) {
		const key = uri.toString();
		const timer = timers.get(key);
		if (timer) clearTimeout(timer);
		timers.delete(key);
		diagnostics.delete(uri);
	}

	context.subscriptions.push(
		diagnostics,
		vscode.languages.registerDefinitionProvider(SELECTOR, {
			provideDefinition: (document, position) => definition(document, position),
		}),
		vscode.languages.registerReferenceProvider(SELECTOR, {
			provideReferences: (document, position, found) =>
				references(document, position, Boolean(found && found.includeDeclaration)),
		}),
		vscode.languages.registerDocumentSymbolProvider(SELECTOR, {
			provideDocumentSymbols: (document) => outline(document),
		}),
		vscode.workspace.onDidOpenTextDocument((document) => check(document)),
		vscode.workspace.onDidChangeTextDocument((event) => later(event.document)),
		vscode.workspace.onDidSaveTextDocument((document) => check(document)),
		vscode.workspace.onDidCloseTextDocument((document) => forget(document.uri))
	);

	for (const document of vscode.workspace.textDocuments || []) check(document);
}

module.exports = { register };
