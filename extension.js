const fs = require("fs");
const path = require("path");
const vscode = require("vscode");
const testing = require("./testing");
const features = require("./features");
const grfon = require("./grfon-features");
const grfonSchema = require("./grfon-schema");
const notebook = require("./notebook");
const run = require("./run");
const { readEnvValue, findOnPath } = require("./interpreter");

const SETTING = "miniscript2.interpreterPath";
const ENV_VAR = "MINISCRIPT_EXE_PATH";
const DEFAULT_INTERPRETER = "miniscript";

// The folder a file belongs to: its workspace folder, the folder it sits in, or the first
// workspace folder for a document that has no file yet, such as a new notebook.
function projectDirFor(uri) {
	const folder = vscode.workspace.getWorkspaceFolder(uri);
	if (folder) return folder.uri.fsPath;
	if (uri.scheme === "file") return path.dirname(uri.fsPath);
	const folders = vscode.workspace.workspaceFolders;
	return folders && folders.length ? folders[0].uri.fsPath : process.cwd();
}

function resolveInterpreter(dir) {
	const configured = String(
		vscode.workspace.getConfiguration("miniscript2").get("interpreterPath", "") || ""
	).trim();
	if (configured) {
		const resolved = path.resolve(dir, configured);
		if (fs.existsSync(resolved)) return { command: resolved };
		return {
			problem: `${SETTING} points at ${configured}, which does not exist.`,
		};
	}

	const fromEnv = readEnvValue(dir, ENV_VAR);
	if (fromEnv) {
		const resolved = path.resolve(dir, fromEnv);
		if (fs.existsSync(resolved)) return { command: resolved };
		return {
			problem: `${ENV_VAR} in .env points at ${fromEnv}, which does not exist.`,
		};
	}

	const onPath = findOnPath(DEFAULT_INTERPRETER);
	if (onPath) return { command: onPath };

	return {
		problem:
			`No MiniScript interpreter configured. Set ${SETTING}, ` +
			`or add ${ENV_VAR}=<path to miniscript.exe> to ${path.join(dir, ".env")}.`,
	};
}

function activate(context) {
	run.register(context, { resolveInterpreter, projectDirFor, readEnvValue });
	testing.register(context, { resolveInterpreter });
	features.register(context);
	// A .grfon document is squiggled with the clause lists of the reader in its own folder, asked
	// once and cached; a workspace without one keeps to the references.
	grfon.register(context, {
		schemaFor: (uri) => {
			const dir = projectDirFor(uri);
			const found = resolveInterpreter(dir);
			return found.command ? grfonSchema.read(dir, found.command) : undefined;
		},
	});
	notebook.register(context, { resolveInterpreter, projectDirFor, readEnvValue });
}

function deactivate() {}

module.exports = { activate, deactivate };
