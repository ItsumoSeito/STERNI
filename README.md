# NPM Version Finder

A utility script to find the earliest version of an NPM package that contains at least a specified version of a dependency (including transitive dependencies). This is particularly useful when dealing with vulnerable package versions and finding safe upgrade paths.

## Use Case

When a security vulnerability is discovered in a dependency (direct or transitive), you often need to find the earliest version of your package that includes a patched version of that dependency. This script automates that search by recursively analyzing the entire dependency tree.

## Installation

```bash
cd npm-version-finder
npm install
```

## Usage

```bash
node find-version.js <target-package[@version]> <dependency-package@min-version>
```

Or using npm scripts:

```bash
npm start <target-package[@version]> <dependency-package@min-version>
```

### Parameters

- `target-package[@version]`: The package you want to find a version for
  - Optional: Specify a minimum version to start checking from (useful for reducing search time)
- `dependency-package@min-version`: The dependency package you're checking for with its minimum required version

### Examples

Find the earliest version of `express` that has at least version `1.20.0` of `body-parser`:

```bash
node find-version.js express body-parser@1.20.0
# or
npm start express body-parser@1.20.0
```

Find the earliest version of `express` **starting from 4.21.2** that has `body-parser@1.20.0` (much faster):

```bash
node find-version.js express@4.21.2 body-parser@1.20.0
# or
npm start express@4.21.2 body-parser@1.20.0
```

Find the earliest version of `react-scripts` that has at least version `5.0.0` of `webpack`:

```bash
npm start react-scripts webpack@5.0.0
```

Works with scoped packages too:

```bash
npm start @babel/core@7.0.0 @babel/parser@7.20.0
```

## How It Works

1. Fetches all available versions of the target package using `npm view`
2. Sorts versions in ascending order (oldest to newest)
3. For each version, uses `pacote` to fetch the package manifest
4. Recursively traverses the entire dependency tree (up to 10 levels deep) to find the specified dependency
5. Checks if the dependency version satisfies the minimum requirement
6. Returns the first (earliest) version that meets the criteria
7. Caches package manifests to improve performance and reduce API calls

### Key Features

- **Transitive Dependency Support**: Searches through all nested dependencies, not just direct ones
- **Performance Optimized**: Uses `pacote` for efficient manifest fetching and caching
- **Version Filtering**: Optionally specify a minimum version to start checking from, dramatically reducing search time
- **Flexible Argument Format**: Uses standard `package@version` notation
- **Scoped Package Support**: Works with scoped packages like `@babel/core`
- **Depth Tracking**: Shows whether the dependency is direct or transitive, and how deep
- **Dependency Path**: Displays the full path from the target package to the found dependency
- **Error Handling**: Gracefully handles missing or unpublished packages

## Output

The script will display:

- Progress information as it searches
- The earliest matching version found
- The exact dependency version range in that version
- Whether it's a direct or transitive dependency
- The dependency path (if transitive)
- A summary of the result

### Example Output (Direct Dependency)

Without version filtering (checks all 283 versions):

```bash
$ npm start express body-parser@1.20.0

Searching for earliest version of "express" with "body-parser" >= 1.20.0...
(Including transitive dependencies)

Found 283 versions of express
Checking each version (this may take a while)...

Progress: 1/283 versions checked...
Progress: 11/283 versions checked...
...
Progress: 251/283 versions checked...

✓ Found: express@4.18.0
  └─ body-parser: 1.20.0
  └─ Depth: direct dependency

Result:
  Package: express@4.18.0
  Dependency: body-parser@1.20.0
  Dependency Type: Direct
```

With version filtering (much faster, only checks versions >= 4.15.0):
```bash
$ npm start express@4.15.0 body-parser@1.20.0

Searching for earliest version of "express" with "body-parser" >= 1.20.0...
(Including transitive dependencies)

Found 283 versions of express
Filtering to 68 versions (>= 4.15.0)
Checking each version (this may take a while)...

Progress: 1/68 versions checked...
Progress: 11/68 versions checked...
...

✓ Found: express@4.18.0
  └─ body-parser: 1.20.0
  └─ Depth: direct dependency

Result:
  Package: express@4.18.0
  Dependency: body-parser@1.20.0
  Dependency Type: Direct
```

### Example Output (Transitive Dependency)
```
Searching for earliest version of "react-scripts" with "webpack" >= 5.0.0...
(Including transitive dependencies)

Found 150 versions of react-scripts
Checking each version (this may take a while)...

✓ Found: react-scripts@5.0.0
  └─ webpack: ^5.64.0
  └─ Depth: direct dependency

Result:
  Package: react-scripts@5.0.0
  Dependency: webpack@^5.64.0
  Dependency Type: Direct
```

If the dependency is found transitively, the output will show:
```
✓ Found: some-package@1.0.0
  └─ target-dep: ^2.0.0
  └─ Depth: 2 levels deep
  └─ Path: some-package → intermediate-package → target-dep
```

## Requirements

- Node.js (v14 or higher recommended for `pacote` compatibility)
- npm (available in PATH)
- Internet connection to query the NPM registry

## Dependencies

- `semver`: For semantic version comparison
- `pacote`: For efficient package manifest fetching

## Performance Considerations

- The script recursively analyzes dependency trees, which can be time-consuming for packages with many versions
- **Recommended**: Specify a minimum version for the target package to significantly reduce search time
  - Example: If you're currently on `express@4.21.2`, use `express@4.21.2` instead of just `express`
  - This can reduce the search from 283 versions to just a handful
- Manifest caching significantly improves performance for packages with overlapping dependencies
- Errors from old/unpublished packages are handled gracefully and won't stop the search
- The recursion depth is limited to 10 levels to avoid extremely deep trees
- Progress is shown every 10 versions to give feedback during long-running searches

### Performance Tips

1. **Always specify a minimum target version when possible** - This is the biggest performance improvement
2. For popular packages with hundreds of versions, expect the full search to take several minutes
3. The script caches manifests, so checking multiple dependencies in the same package will be faster
4. Use `--` to pass arguments through npm: `npm start -- express@4.0.0 body-parser@1.20.0`

