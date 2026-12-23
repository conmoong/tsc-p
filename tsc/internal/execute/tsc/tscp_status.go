package tsc

import (
	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
)

// hasErrorDiagnostics reports whether any diagnostic is error-category.
//
// tsc-p addition, called from EmitAndReportStatistics in emit.go. Upstream
// decides the exit status by counting every diagnostic, while its own error
// summary ("Found N errors") counts only error-category ones; this makes the
// exit status agree with the summary. No upstream message is warning-category,
// so upstream behaviour is unchanged. It exists so tsc-p's emit plugins can
// report warnings -- a graph rule at "warning" severity, a deprecated plugin
// name -- without failing a build that otherwise succeeds.
//
// It lives in its own file, not at the end of emit.go: the end of a file is
// where upstream appends too, so code appended there is what conflicts.
func hasErrorDiagnostics(diags []*ast.Diagnostic) bool {
	for _, d := range diags {
		if d.Category() == diagnostics.CategoryError {
			return true
		}
	}
	return false
}
