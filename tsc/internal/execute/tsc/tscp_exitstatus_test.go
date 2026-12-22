package tsc

// tsc-p addition: a new test file in an upstream package, never an edit to
// an upstream test, so upstream merges cannot conflict with it.

import (
	"context"
	"io"
	"testing"
	"time"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/bundled"
	"github.com/microsoft/TypeScript/tsc/internal/compiler"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
	"github.com/microsoft/TypeScript/tsc/internal/tsoptions"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
	"github.com/microsoft/TypeScript/tsc/internal/vfs/vfstest"
	"gotest.tools/v3/assert"
)

func diagnosticOf(category diagnostics.Category) *ast.Diagnostic {
	return namedDiagnostic(category, "finding")
}

// namedDiagnostic gives each diagnostic its own text, so the sort and
// de-duplication every build applies cannot merge two of them.
func namedDiagnostic(category diagnostics.Category, text string) *ast.Diagnostic {
	d := ast.NewCompilerDiagnostic(diagnostics.Tscp_graph_0, text)
	d.SetCategory(category)
	return d
}

// TestHasErrorDiagnosticsIgnoresNonErrors pins that only error-category
// diagnostics decide the exit status, so plugin warnings are reported
// without failing the build — matching upstream's own error summary.
func TestHasErrorDiagnosticsIgnoresNonErrors(t *testing.T) {
	t.Parallel()

	assert.Assert(t, !hasErrorDiagnostics(nil))
	assert.Assert(t, !hasErrorDiagnostics([]*ast.Diagnostic{
		diagnosticOf(diagnostics.CategoryWarning),
		diagnosticOf(diagnostics.CategoryMessage),
		diagnosticOf(diagnostics.CategorySuggestion),
	}), "a build with only non-error diagnostics must succeed")
	assert.Assert(t, hasErrorDiagnostics([]*ast.Diagnostic{
		diagnosticOf(diagnostics.CategoryWarning),
		diagnosticOf(diagnostics.CategoryError),
	}), "one error among warnings must still fail the build")
}

// cannedEmitProgram answers Emit with a fixed result, which is how a plugin's
// diagnostics reach the exit status: inside the emit result.
type cannedEmitProgram struct {
	compiler.ProgramLike
	result *compiler.EmitResult
}

func (p *cannedEmitProgram) Emit(context.Context, compiler.EmitOptions) *compiler.EmitResult {
	return p.result
}

// TestEmitAndReportStatisticsExitStatusFollowsErrorDiagnosticsOnly pins the
// wiring in EmitAndReportStatistics that TestHasErrorDiagnosticsIgnoresNonErrors
// cannot: that the exit status is decided by hasErrorDiagnostics rather than by
// counting every diagnostic. If an upstream merge ever drops those two lines,
// plugin warnings fail builds again, and this is the test that says so.
func TestEmitAndReportStatisticsExitStatusFollowsErrorDiagnosticsOnly(t *testing.T) {
	t.Parallel()
	if !bundled.Embedded {
		t.Skip("bundled files are not embedded")
	}

	warning := namedDiagnostic(diagnostics.CategoryWarning, "a warning")
	failure := namedDiagnostic(diagnostics.CategoryError, "an error")
	cases := []struct {
		name        string
		diagnostics []*ast.Diagnostic
		emitSkipped bool
		want        ExitStatus
	}{
		{"a warning alone does not fail the build", []*ast.Diagnostic{warning}, false, ExitStatusSuccess},
		{"a warning alone does not fail it when emit was skipped either", []*ast.Diagnostic{warning}, true, ExitStatusSuccess},
		{"an error fails it, outputs generated", []*ast.Diagnostic{failure}, false, ExitStatusDiagnosticsPresent_OutputsGenerated},
		{"an error among warnings fails it", []*ast.Diagnostic{warning, failure}, false, ExitStatusDiagnosticsPresent_OutputsGenerated},
		{"an error with emit skipped", []*ast.Diagnostic{failure}, true, ExitStatusDiagnosticsPresent_OutputsSkipped},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			fs := bundled.WrapFS(vfstest.FromMap(map[string]any{"/project/a.ts": "export const a = 1;"}, tspath.CaseSensitive))
			config := tsoptions.NewParsedCommandLine(&core.CompilerOptions{Target: core.ScriptTargetES2022}, []tspath.RootedFilePath{"/project/a.ts"}, nil, "/project", tspath.CaseSensitive)
			program, err := compiler.NewProgram(t.Context(), compiler.ProgramOptions{
				Config: config,
				Host:   compiler.NewCompilerHost(fs, bundled.LibPath(), nil, nil, nil),
			})
			assert.NilError(t, err)

			reported := 0
			result, _ := EmitAndReportStatistics(t.Context(), EmitInput{
				Sys:                &timingTestSystem{fs: fs, clock: &controlledClock{now: time.Unix(0, 0)}},
				ProgramLike:        &cannedEmitProgram{ProgramLike: program, result: &compiler.EmitResult{EmitSkipped: tc.emitSkipped, Diagnostics: tc.diagnostics}},
				Program:            program,
				Config:             config,
				ReportDiagnostic:   func(*ast.Diagnostic) { reported++ },
				ReportErrorSummary: func([]*ast.Diagnostic) {},
				Writer:             io.Discard,
				CompileTimes:       &CompileTimes{},
			})
			assert.Equal(t, result.Status, tc.want)
			assert.Equal(t, reported, len(tc.diagnostics), "every plugin diagnostic must still be reported")
		})
	}
}
