# OKF's validator

`validate.py` is an unmodified copy from
[open-knowledge-format](https://github.com/open-knowledge-format/open-knowledge-format)
(`skills/okf-generate/scripts/validate.py` at commit `dfef2d1572aba0f9a1b7d305f6cf02836b62cce1`), under the
Apache License 2.0 (`LICENSE.txt`). Only tests use it, and it isn't published in the package.

`okf-validator.spec.ts` runs it on exports. It needs Python 3 with PyYAML:
`pip install pyyaml`, or set `OKF_PYTHON` to a Python that has it. Without one the tests
are skipped, unless `OKF_PYTHON` is set, as it is in CI: then they fail.

To update it, copy the file again and change the commit above.
