"""usdchecker equivalent for the pip `usd-core` wheels that ship pxr.UsdUtils.ComplianceChecker (<= 25.11): checks one .usda / .usdz file.

Usage: python usdchecker.py FILE [--arkit]
Prints errors, failed checks and warnings; exit status 1 when there is an error or a failed check.
"""

import sys

try:
    from pxr.UsdUtils import ComplianceChecker
except ImportError:
    print("this usd-core ships no pxr.UsdUtils.ComplianceChecker (removed after 25.11): use usd-core <= 25.11 or an OpenUSD build with usdchecker")
    sys.exit(2)

path = sys.argv[1]
checker = ComplianceChecker(arkit="--arkit" in sys.argv, skipARKitRootLayerCheck=False, rootPackageOnly=False, skipVariants=False, verbose=False, assetLevelChecks=True)
checker.CheckCompliance(path)
errors = checker.GetErrors()
failed = checker.GetFailedChecks()
for line in errors:
    print("ERROR:", line)
for line in failed:
    print("FAILED:", line)
for line in checker.GetWarnings():
    print("WARNING:", line)
sys.exit(1 if errors or failed else 0)
