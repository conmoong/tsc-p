package pathrewrite

import (
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/module"
	"github.com/microsoft/TypeScript/tsc/internal/printer"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
)

// moduleResolver is the narrow, optional capability the host rewriter needs
// beyond printer.EmitHost. The compiler's emit host implements it; test
// hosts that do not are simply left unrewritten.
type moduleResolver interface {
	GetResolvedModuleFromModuleSpecifier(file ast.HasFileName, moduleSpecifier *ast.StringLiteralLike) *module.ResolvedModule
}

// textModeResolver is a further optional capability used to resolve
// specifiers on synthesised nodes (for example the import types the
// declaration transformer creates for inferred return types), whose parent
// chains cannot support the per-usage resolution-mode computation. The
// lookup falls back to the file's default resolution mode; a cache miss
// simply leaves the specifier unrewritten.
type textModeResolver interface {
	GetResolvedModule(file ast.HasFileName, moduleReference string, mode core.ResolutionMode) *module.ResolvedModule
	GetDefaultResolutionModeForFile(file ast.HasFileName) core.ResolutionMode
}

// hostRewriter rewrites specifiers using the compiler's own resolution
// results. It holds only immutable references and is safe for concurrent
// use across files.
type hostRewriter struct {
	resolver        moduleResolver
	options         *Options
	caseSensitivity tspath.CaseSensitivity
	jsx             core.JsxEmit
}

var _ ModuleSpecifierRewriter = (*hostRewriter)(nil)

// NewHostRewriter returns a rewriter backed by the emit host's module
// resolution, or nil when the host cannot supply it. A nil options uses
// the defaults (everything rewritten, with extensions).
func NewHostRewriter(host printer.EmitHost, options *Options) ModuleSpecifierRewriter {
	resolver, ok := host.(moduleResolver)
	if !ok {
		return nil
	}
	if options == nil {
		options = defaultOptions()
	}
	rewriter := &hostRewriter{
		resolver:        resolver,
		options:         options,
		caseSensitivity: host.CaseSensitivity(),
	}
	if compilerOptions := host.Options(); compilerOptions != nil {
		rewriter.jsx = compilerOptions.Jsx
	}
	return rewriter
}

// RewriteModuleSpecifier implements ModuleSpecifierRewriter.
func (r *hostRewriter) RewriteModuleSpecifier(context RewriteContext, specifier string) (string, bool) {
	if context.SourceFile == nil || context.SpecifierNode == nil {
		return specifier, false
	}

	rewrite, withExtension := r.options.decide(specifier)
	if !rewrite {
		return specifier, false
	}

	resolved := resolveSpecifier(r.resolver, context.SourceFile, context.SpecifierNode, specifier)
	if !resolved.IsResolved() {
		return specifier, false
	}
	// Never rewrite package imports: a specifier resolving into
	// node_modules must keep its published form.
	if resolved.IsExternalLibraryImport || strings.Contains(string(resolved.ResolvedFileName), "/node_modules/") {
		return specifier, false
	}

	outputExt, ok := outputExtension(resolved.Extension, r.jsx)
	if !ok {
		return specifier, false
	}
	// Extensionless rewrites drop the mapped extension — except for .json,
	// which TypeScript itself requires and which is broken at runtime
	// without it.
	if !withExtension && outputExt != tspath.ExtensionJson {
		outputExt = ""
	}
	target := strings.TrimSuffix(string(resolved.ResolvedFileName), resolved.Extension) + outputExt

	relative := tspath.GetRelativePathFromFile(string(context.SourceFile.FileName()), target, r.caseSensitivity)
	relative = tspath.EnsurePathIsNonModuleName(relative)
	if relative == specifier {
		return specifier, false
	}
	return relative, true
}

// outputExtension maps a resolved file's extension to the extension its
// emitted counterpart will have, matching the compiler's own output paths
// (outputpaths.GetOutputExtension). The mapping depends only on the
// resolved file and the jsx option, never on the emitting module format: a
// .ts file emits foo.js whether the output is ESM or CommonJS, .mts always
// emits .mjs, and .cts always emits .cjs, so the same specifier is correct
// in both pipelines. Under "jsx": "preserve", .tsx and .jsx files emit
// .jsx. Extensions with no emitted mapping (notably .json, which must
// survive as-is) map to themselves; unknown extensions (a content-mapped
// file, an allowArbitraryExtensions declaration such as foo.d.css.ts)
// report ok == false and the specifier is left alone.
func outputExtension(resolvedExtension string, jsx core.JsxEmit) (ext string, ok bool) {
	switch resolvedExtension {
	case tspath.ExtensionTsx, tspath.ExtensionJsx:
		if jsx == core.JsxEmitPreserve {
			return tspath.ExtensionJsx, true
		}
		return tspath.ExtensionJs, true
	case tspath.ExtensionTs, tspath.ExtensionDts:
		return tspath.ExtensionJs, true
	case tspath.ExtensionMts, tspath.ExtensionDmts:
		return tspath.ExtensionMjs, true
	case tspath.ExtensionCts, tspath.ExtensionDcts:
		return tspath.ExtensionCjs, true
	case tspath.ExtensionJs:
		// Already-JavaScript sources (allowJs) emit under .js.
		return tspath.ExtensionJs, true
	case tspath.ExtensionMjs:
		return tspath.ExtensionMjs, true
	case tspath.ExtensionCjs:
		return tspath.ExtensionCjs, true
	case tspath.ExtensionJson:
		// JSON is not transformed; the specifier must keep .json.
		return tspath.ExtensionJson, true
	default:
		return "", false
	}
}

// ResolveSpecifier resolves a module specifier using the same tiered
// strategy this plugin's own rewriting relies on: the compiler's per-usage
// resolution-cache lookup when specifierNode has a usable parent chain, and
// a text-keyed cache lookup probing plausible resolution modes when it
// doesn't (or the first tier has no entry). It only ever reports resolutions
// the program itself performed; a specifier the compiler never resolves,
// such as a source-phase import, comes back unresolved. Exported so other
// tsc-p plugins needing robust specifier resolution (for example
// @conmoong/graph) reuse this exact mechanism rather than risking a second,
// diverging copy. Returns nil (not resolved) if host does not support the
// resolution capabilities this requires — real hosts always do; only
// degenerate test hosts might not.
func ResolveSpecifier(host printer.EmitHost, sourceFile *ast.SourceFile, specifierNode *ast.Node, specifierText string) *module.ResolvedModule {
	resolver, ok := host.(moduleResolver)
	if !ok {
		return nil
	}
	return resolveSpecifier(resolver, sourceFile, specifierNode, specifierText)
}

func resolveSpecifier(resolver moduleResolver, sourceFile *ast.SourceFile, specifierNode *ast.Node, specifierText string) *module.ResolvedModule {
	var resolved *module.ResolvedModule
	if hasUsableParentChain(specifierNode) {
		resolved = resolver.GetResolvedModuleFromModuleSpecifier(sourceFile, specifierNode)
		// A non-nil but unresolved entry means the program looked up this
		// exact usage, in its exact resolution mode, and failed — the same
		// failure it reports as TS2307. That answer is authoritative. The
		// fallbacks below exist for specifiers with *no* entry (synthesised
		// nodes, or ones the loader never walked); letting them run here
		// would probe other modes and rewrite a specifier the compiler
		// rejects. Concretely: under nodenext a dynamic import() resolves in
		// ESM mode even inside a CommonJS file, so an extensionless alias is
		// unresolvable there — yet a CommonJS-mode retry, which probes
		// extensions, would find it.
		if resolved != nil && !resolved.IsResolved() {
			return resolved
		}
	}
	if !resolved.IsResolved() {
		if textMode, ok := resolver.(textModeResolver); ok {
			// Synthesised node with an incomplete parent chain (or a usable
			// chain whose cache lookup missed): the per-usage mode
			// computation would dereference nil parents in the former case,
			// so fall back to a text lookup against the program's resolution
			// cache. The cache is keyed by (text, mode) and the mode this
			// usage was stored under is unrecoverable here, so probe the
			// possible modes in order of likelihood; a hit is always a
			// resolution the program genuinely performed for this text in
			// this file.
			resolved = resolveByProbingModes(textMode.GetDefaultResolutionModeForFile(sourceFile), func(mode core.ResolutionMode) *module.ResolvedModule {
				return textMode.GetResolvedModule(sourceFile, specifierText, mode)
			})
		}
	}
	return resolved
}

// resolveByProbingModes tries resolve, in order, against defaultMode and
// then the other resolution modes a usage could plausibly have been
// recorded under, stopping at the first resolved result. The exact mode a
// specifier's usage corresponds to cannot be recovered from a synthesised
// node with no usable parent chain, so likely modes are tried in order
// instead.
func resolveByProbingModes(defaultMode core.ResolutionMode, resolve func(mode core.ResolutionMode) *module.ResolvedModule) *module.ResolvedModule {
	modes := [...]core.ResolutionMode{defaultMode, core.ResolutionModeNone, core.ResolutionModeESM, core.ResolutionModeCommonJS}
	seen := map[core.ResolutionMode]bool{}
	for _, mode := range modes {
		if seen[mode] {
			continue
		}
		seen[mode] = true
		if resolved := resolve(mode); resolved.IsResolved() {
			return resolved
		}
	}
	return nil
}

// hasUsableParentChain reports whether the specifier node's parent chain is
// complete enough for the compiler's resolution-mode computation (see
// getModeForUsageLocation and getEmitSyntaxForUsageLocationWorker in
// internal/compiler/fileloader.go), which dereferences Parent — and for
// some shapes Parent.Parent — without nil checks.
func hasUsableParentChain(node *ast.Node) bool {
	parent := node.Parent
	if parent == nil {
		return false
	}
	switch {
	case ast.IsLiteralTypeNode(parent), // import type: needs the ImportTypeNode above
		ast.IsExternalModuleReference(parent), // import-equals: needs the declaration above
		ast.IsParenthesizedExpression(parent): // walked through when detecting import()
		return parent.Parent != nil
	}
	return true
}
