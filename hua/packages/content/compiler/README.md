# @hua/compiler

The compiler package contains pure functions that read storyboard text into ordered shot records and diagnostics. `parseShotText` reads duration settings, stable shot IDs, first-frame prompts, and predecessor references. It reports duplicate shot numbers or IDs, missing predecessors, and predecessor cycles. It does not create a plan graph or access services.

The parser follows mina's storyboard shot header, duration, and continuation conventions. The package keeps those rules independent from mina's framework and service code.
