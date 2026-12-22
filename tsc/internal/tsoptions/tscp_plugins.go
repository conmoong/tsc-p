package tsoptions

import "github.com/microsoft/TypeScript/tsc/internal/collections"

// tsc-p: inheriting compilerOptions.plugins across `extends`.
//
// The typed options merge in parseConfig carries at most plugin *names* across
// `extends` (core.CompilerOptions keeps nothing else of a plugins entry), and
// never the raw entries. tsc-p's plugins read their names and options -- alias,
// define, rules -- from ParsedCommandLine.Raw, so the array is collected here so
// that a plugins array declared only in a base config stays visible there.
//
// Permanent, not pending upstream: reported as microsoft/TypeScript#63975, where
// the only maintainer reply was "We don't even support plugins?" and the issue
// became a documentation task. That is reasonable upstream, where nothing reads
// the array; tsc-p reads it to activate its compiled-in plugins, so the fork
// needs it. Do not re-file it.
//
// parseConfig (tsconfigparsing.go) holds only a local variable and one call to
// each function below, so the part of that upstream file that can conflict on a
// sync merge stays as small as possible. The array is deliberately NOT a field
// of extendsResult: that struct is gofmt-aligned, so any upstream change that
// adds a longer field name re-aligns, and therefore touches, every line of it.

// tscpExtendedPlugins is called once per extended config, with that config's
// raw JSON object. It returns that config's compilerOptions.plugins array if it
// declares one, otherwise current, so the last extended config that declares
// plugins wins.
func tscpExtendedPlugins(extendsRaw any, current []any) []any {
	if extendedRawMap, ok := extendsRaw.(*collections.OrderedMap[string, any]); ok {
		if extendedCompilerOptions, ok := extendedRawMap.GetOrZero("compilerOptions").(*collections.OrderedMap[string, any]); ok {
			if plugins, ok := extendedCompilerOptions.GetOrZero("plugins").([]any); ok {
				return plugins
			}
		}
	}
	return current
}

// tscpApplyExtendedPlugins is called once, after every extended config has been
// visited, with the own config's raw JSON object and the array collected by
// tscpExtendedPlugins. The own config's own plugins array, if it has one, wins.
func tscpApplyExtendedPlugins(ownRaw any, plugins []any) {
	if plugins == nil {
		return
	}
	ownRawMap := ownRaw.(*collections.OrderedMap[string, any])
	ownCompilerOptions, ok := ownRawMap.GetOrZero("compilerOptions").(*collections.OrderedMap[string, any])
	if !ok {
		ownCompilerOptions = collections.NewOrderedMapWithSizeHint[string, any](1)
		ownRawMap.Set("compilerOptions", ownCompilerOptions)
	}
	if !ownCompilerOptions.Has("plugins") {
		ownCompilerOptions.Set("plugins", plugins)
	}
}
