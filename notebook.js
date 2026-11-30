// notebook.js — the VS Code side of a MiniScript notebook: the `.msnb` file format, the
// controller that runs a cell, and the commands that open and restart one notebook's
// session. notebook-session.js holds the interpreter process and the protocol; this file
// only turns cells and their output into what VS Code asks for.

const path = require("path");
const vscode = require("vscode");
const { NotebookSession } = require("./notebook-session");
const { readCells, outputsOf, toMarkdown, notebookEnvironment } = require("./notebook-markdown");

const NOTEBOOK_TYPE = "miniscript-notebook";
const LANGUAGE = "miniscript";
const STARTER = '// Shift+Enter runs this cell.\nprint "Hello, MiniScript!"';

function codeCell(source) {
	return new vscode.NotebookCellData(vscode.NotebookCellKind.Code, source, LANGUAGE);
}

// Something a cell drew with `notebook.mermaid(...)` or `notebook.svg(...)`: the helper
// names the type and the session hands over the text, so one output item carries either.
function drawnOutput(draw) {
	return new vscode.NotebookCellOutput([
		vscode.NotebookCellOutputItem.text(draw.text, draw.mime),
	]);
}

// The file is JSON: a list of cells, each one a kind and its source. Markdown cells are
// kept as themselves, so a notebook can explain the code between its cells. The reading
// itself is notebook-markdown.js's, which the command-line export shares.
function deserialize(bytes) {
	const cells = readCells(Buffer.from(bytes).toString("utf8")).map((cell) =>
		cell.kind === "markdown"
			? new vscode.NotebookCellData(vscode.NotebookCellKind.Markup, cell.source, "markdown")
			: codeCell(cell.source)
	);
	if (!cells.length) cells.push(codeCell(""));
	return new vscode.NotebookData(cells);
}

function serialize(data) {
	const cells = data.cells.map((cell) => ({
		kind: cell.kind === vscode.NotebookCellKind.Markup ? "markdown" : "code",
		language: cell.languageId,
		source: cell.value,
	}));
	return Buffer.from(`${JSON.stringify({ version: 1, cells }, null, "\t")}\n`, "utf8");
}

// resolveInterpreter and projectDirFor come from extension.js, so a notebook finds the
// interpreter and the project the same way Run MiniScript File and the Testing panel do.
function register(context, { resolveInterpreter, projectDirFor }) {
	const controller = vscode.notebooks.createNotebookController(
		"miniscript2-notebook",
		NOTEBOOK_TYPE,
		"MiniScript 2",
		(cells, notebook, control) => execute(cells, notebook, control)
	);
	controller.supportedLanguages = [LANGUAGE];
	controller.supportsExecutionOrder = true;
	context.subscriptions.push(controller);

	context.subscriptions.push(
		vscode.workspace.registerNotebookSerializer(
			NOTEBOOK_TYPE,
			{ deserializeNotebook: deserialize, serializeNotebook: serialize },
			{ transientOutputs: true }
		)
	);

	// notebook uri -> the interpreter process its cells share.
	const sessions = new Map();
	let order = 0;

	function sessionFor(notebook, dir, interpreter) {
		const key = notebook.uri.toString();
		let session = sessions.get(key);
		if (!session) {
			const file =
				notebook.uri.scheme === "file"
					? notebook.uri.fsPath
					: path.join(dir, "untitled.msnb");
			session = new NotebookSession({
				command: interpreter.command,
				cwd: dir,
				env: notebookEnvironment(dir, path.dirname(file)),
				// The notebook stands in for the entry script a program would have, so
				// a loader that asks `shellArgs` where it was started finds an answer.
				shellArgs: [file],
			});
			sessions.set(key, session);
		}
		return session;
	}

	async function execute(cells, notebook, control) {
		const dir = projectDirFor(notebook.uri);
		const interpreter = resolveInterpreter(dir);

		for (const cell of cells) {
			if (cell.kind !== vscode.NotebookCellKind.Code) continue;

			const execution = control.createNotebookCellExecution(cell);
			execution.executionOrder = ++order;
			execution.start(Date.now());

			if (interpreter.problem) {
				await execution.replaceOutput([
					new vscode.NotebookCellOutput([
						vscode.NotebookCellOutputItem.error(new Error(interpreter.problem)),
					]),
				]);
				execution.end(false, Date.now());
				continue;
			}

			const session = sessionFor(notebook, dir, interpreter);
			const cancellation = execution.token.onCancellationRequested(() => session.stop());
			let printed = "";
			const result = await session.run(
				cell.document.getText(),
				(text) => {
					printed += text;
					// The whole of what the cell has printed so far: replaceOutput replaces, so
					// handing over only the newest piece would hide the pieces before it.
					execution.replaceOutput([
						new vscode.NotebookCellOutput([vscode.NotebookCellOutputItem.stdout(printed)]),
					]);
				},
				// The cell's `input`: an input box with the cell's own prompt. Escape stops the
				// cell, and stopping the cell closes the box.
				(prompt) =>
					vscode.window.showInputBox(
						{
							title: "MiniScript input",
							prompt: prompt.trim() || "The cell is waiting for a line of input.",
							ignoreFocusOut: true,
						},
						execution.token
					)
			);
			cancellation.dispose();

			if (result.success) {
				for (const draw of result.draws || []) await execution.appendOutput(drawnOutput(draw));
				execution.end(true, Date.now());
				continue;
			}
			const outputs = [];
			if (printed) {
				outputs.push(
					new vscode.NotebookCellOutput([vscode.NotebookCellOutputItem.stdout(printed)])
				);
			}
			for (const draw of result.draws || []) outputs.push(drawnOutput(draw));
			outputs.push(
				new vscode.NotebookCellOutput([
					vscode.NotebookCellOutputItem.error(new Error(result.error)),
				])
			);
			await execution.replaceOutput(outputs);
			execution.end(false, Date.now());
		}
	}

	async function newNotebook() {
		const data = new vscode.NotebookData([codeCell(STARTER)]);
		const notebook = await vscode.workspace.openNotebookDocument(NOTEBOOK_TYPE, data);
		await vscode.window.showNotebookDocument(notebook);
	}

	function restartNotebook() {
		const editor = vscode.window.activeNotebookEditor;
		const notebook = editor ? editor.notebook : undefined;
		if (!notebook || notebook.notebookType !== NOTEBOOK_TYPE) {
			vscode.window.showWarningMessage("Open a MiniScript notebook to restart its session.");
			return;
		}
		const key = notebook.uri.toString();
		const session = sessions.get(key);
		if (session) {
			session.dispose();
			sessions.delete(key);
		}
		vscode.window.showInformationMessage(
			"MiniScript session restarted. The next cell starts with a clean slate."
		);
	}

	// The open notebook as one Markdown file, each cell with the outputs it shows now: a
	// cell not run is exported as its code alone. A drawn SVG is written beside the file.
	async function exportMarkdown() {
		const editor = vscode.window.activeNotebookEditor;
		const notebook = editor ? editor.notebook : undefined;
		if (!notebook || notebook.notebookType !== NOTEBOOK_TYPE) {
			vscode.window.showWarningMessage("Open a MiniScript notebook to export it.");
			return;
		}

		const source =
			notebook.uri.scheme === "file"
				? notebook.uri.fsPath
				: path.join(projectDirFor(notebook.uri), "untitled.msnb");
		const target = await vscode.window.showSaveDialog({
			defaultUri: vscode.Uri.file(source.replace(/\.msnb$/i, "") + ".md"),
			filters: { Markdown: ["md"] },
			saveLabel: "Export",
		});
		if (!target) return;

		const cells = notebook.getCells().map((cell) => ({
			kind: cell.kind === vscode.NotebookCellKind.Markup ? "markdown" : "code",
			source: cell.document.getText(),
			outputs: cell.outputs.flatMap((output) => outputsOf(output.items)),
		}));
		const name = path.basename(target.fsPath).replace(/\.md$/i, "");
		const { markdown, files } = toMarkdown(cells, { name });

		const folder = vscode.Uri.file(path.dirname(target.fsPath));
		await vscode.workspace.fs.writeFile(target, Buffer.from(markdown, "utf8"));
		for (const file of files) {
			await vscode.workspace.fs.writeFile(
				vscode.Uri.joinPath(folder, file.name),
				Buffer.from(file.text, "utf8")
			);
		}

		const extra = files.length ? ` and ${files.length} SVG file${files.length === 1 ? "" : "s"}` : "";
		const choice = await vscode.window.showInformationMessage(
			`Exported ${path.basename(target.fsPath)}${extra}.`,
			"Open Preview"
		);
		if (choice) await vscode.commands.executeCommand("markdown.showPreview", target);
	}

	context.subscriptions.push(
		vscode.commands.registerCommand("miniscript2.newNotebook", newNotebook),
		vscode.commands.registerCommand("miniscript2.restartNotebook", restartNotebook),
		vscode.commands.registerCommand("miniscript2.exportNotebookMarkdown", exportMarkdown),
		vscode.workspace.onDidCloseNotebookDocument((notebook) => {
			const key = notebook.uri.toString();
			const session = sessions.get(key);
			if (!session) return;
			session.dispose();
			sessions.delete(key);
		}),
		vscode.workspace.onDidChangeConfiguration((event) => {
			if (!event.affectsConfiguration("miniscript2.interpreterPath")) return;
			for (const session of sessions.values()) session.dispose();
			sessions.clear();
		})
	);

	return { controller, sessions };
}

module.exports = { register, deserialize, serialize };
