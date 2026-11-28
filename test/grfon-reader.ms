// grfon-reader.ms — what src/services/document.ms says about the documents a Node test hands it.
//
// One line per file named after this script: "ok" and the file for a document the reader resolves,
// or "refused", the file and the reader's own reason for one it does not. The test that runs it
// (test/grfon-reader.test.js) does so over the project's service documents, so grfon.js's
// squiggles are put to the reader that writes the refusals rather than to a copy of its rules
// written a second time in JavaScript.
//
//   miniscript vscode-miniscript/test/grfon-reader.ms a.grfon b.grfon
//   ok<TAB>a.grfon
//   refused<TAB>b.grfon<TAB>e: other holds facts, and a once was expected

import "../../src/services/document"

document = globals["../../src/services/document"]
tab = char(9)

reason = function(text)
	"The reader's reason for refusing this document, or nothing when it accepts it."
	decl = document.read(text)
	if decl isa error then return decl.message
	decl = document.resolve(decl)
	if decl isa error then return decl.message
	return ""
end function

// shellArgs names this script first, then the files to answer for.
if shellArgs.len > 1 then
	for i in range(1, shellArgs.len - 1)
		path = shellArgs[i]
		text = file.loadRaw(path)
		if text isa error then
			print "refused" + tab + path + tab + text.message
		else
			why = reason(text)
			if why == "" then
				print "ok" + tab + path
			else
				print "refused" + tab + path + tab + why
			end if
		end if
	end for
end if
