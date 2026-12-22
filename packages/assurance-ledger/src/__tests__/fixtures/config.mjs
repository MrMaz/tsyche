// Test fixture: the bundled example ledger requires ts@0.1 and files@0.1, whose module
// specifications aren't published. These are the provisional bindings registered under
// those ids explicitly, for tests only. Requires `npm run build`.
import { filesBinding, tsBinding } from '../../../dist/index.mjs';

export default {
  modules: [
    { ...tsBinding(), id: 'ts' },
    { ...filesBinding(), id: 'files' },
  ],
};
