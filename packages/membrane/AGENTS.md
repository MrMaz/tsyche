# Agent notes for @tsyche/membrane

Known footguns, most likely to bite first. All are silent (no type
error, no runtime throw) unless noted.

- ❌ `Membrane.object(async (base) => ...)` — no annotation on `base`.
  `TBase` falls back to `object`; every field you access later widens
  or disappears from the inferred type.
  ✅ Annotate the parameter: `async (base: User) => ...`.

- ❌ `Membrane.object<User>(...)` — only `TBase` supplied as an
  explicit type argument. TypeScript has no partial type-argument
  inference, so `TPermeate` silently falls back to `unknown` and the
  result loses everything the callback added.
  ✅ Either annotate the callback's `base` parameter instead, or
  supply **all** type arguments explicitly:
  `Membrane.object<User, User & { role: string }>(...)`.

- ❌ `Membrane.object` on an array or tuple base. `ObjectMembrane`
  merges via `Object.assign`, which can't copy the non-enumerable
  `length` property — the result silently behaves like an empty
  array (`Array.isArray` is `false`, `length` is `0`).
  ✅ Use `Membrane.objectReplace` for array/tuple/class-instance
  bases — it returns the callback's value by reference, no merge.

- ❌ Assuming the callback wins a key conflict on `Membrane.object`.
  `ObjectMembrane` gives **base** the win — the opposite of what a
  spread (`{ ...base, ...permeate }`) usually implies.
  ✅ For permeate-wins-on-conflict, use `Membrane.objectReplace` and
  spread base yourself: `async (base) => ({ ...base, ...changes })`.

- ❌ `permeator.permeate(base, repo.save.bind(repo))` — a bound
  method reference as the domain callback. If `save`'s second
  parameter happens to be a structurally compatible optional options
  object, it silently receives `ambient` as that argument instead of
  whatever was intended. This one **does** produce wrong runtime
  behavior, not just a type gap.
  ✅ Wrap it: `(entity) => repo.save(entity)`.

- ❌ `Membrane.nullable(...)` around a callback that tests for `null`
  (`row === null ? null : { ...row, label }`). On a nullish base the
  callback receives an empty object, never `null`, so its "found"
  branch runs and the result is `{ label }` instead of `null`. This
  one **does** produce wrong runtime behavior.
  ✅ Use `Membrane.optional(callback)`: the callback receives `null`,
  and what it returns is the result.

See the [README](README.md#when-to-use-this-and-when-not-to) for the
full picture, including when _not_ to reach for this library at all.
