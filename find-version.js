#!/usr/bin/env node

const { execSync } = require('child_process');
const semver = require('semver');
const pacote = require('pacote');
const chalk = require('chalk');

// Cache for package manifests to avoid redundant API calls
const manifestCache = new Map();

/**
 * Executes a shell command and returns the output as a string
 */
function execCommand(command) {
  try {
    return execSync(command, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] });
  } catch (error) {
    return null;
  }
}

/**
 * Fetches all versions of an NPM package using npm view
 */
function getPackageVersions(packageName) {
  const output = execCommand(`npm view ${packageName} versions --json`);
  if (!output) {
    throw new Error(`Failed to fetch versions for package: ${packageName}`);
  }
  return JSON.parse(output);
}

/**
 * Fetches package manifest using pacote
 */
async function getPackageManifest(packageName, version) {
  const cacheKey = `${packageName}@${version}`;
  
  if (manifestCache.has(cacheKey)) {
    return manifestCache.get(cacheKey);
  }
  
  try {
    const manifest = await pacote.manifest(`${packageName}@${version}`, {
      preferOnline: false,
      cache: process.env.HOME + '/.npm'
    });
    manifestCache.set(cacheKey, manifest);
    return manifest;
  } catch (error) {
    // Suppress error for missing versions as they are expected but clutter the output
    if(error.message && error.message.includes('No matching version found')) {
      return null;
    }
    console.error(chalk.red(`  Error fetching ${packageName}@${version}: ${error.message}`));
    return null;
  }
}

/**
 * Recursively searches for ALL dependency paths in the dependency tree
 * @param {string} packageName - The package to search in
 * @param {string} version - The version of the package
 * @param {string} targetDependency - The dependency we're looking for
 * @param {number} depth - Current depth (for limiting recursion)
 * @param {Set} visited - Set of already visited packages to avoid cycles
 * @returns {Promise<Array>} - Array of all found dependency paths
 */
async function findAllDependencyPaths(packageName, version, targetDependency, depth = 0, visited = new Set()) {
  const MAX_DEPTH = 10; // Limit recursion depth to avoid extremely deep trees
  const allPaths = [];
  
  if (depth > MAX_DEPTH) {
    return allPaths;
  }
  
  const packageKey = `${packageName}@${version}`;
  if (visited.has(packageKey)) {
    return allPaths; // Avoid circular dependencies
  }
  visited.add(packageKey);
  
  const manifest = await getPackageManifest(packageName, version);
  if (!manifest) {
    return allPaths;
  }
  
  const allDependencies = {
    ...manifest.dependencies,
    ...manifest.optionalDependencies,
    ...manifest.peerDependencies
  };
  
  // Check if target dependency is a direct dependency
  if (allDependencies[targetDependency]) {
    const depVersionRange = allDependencies[targetDependency];
    allPaths.push({
      versionRange: depVersionRange,
      depth: depth,
      path: [packageName],
      parentPackage: packageName,
      parentVersion: version
    });
  }
  
  // Recursively check transitive dependencies
  for (const [depName, depVersionRange] of Object.entries(allDependencies)) {
    // Skip if it's the target dependency (already handled above)
    if (depName === targetDependency) {
      continue;
    }
    
    try {
      // Get the actual version that would be installed for this range
      const resolvedVersion = semver.minVersion(depVersionRange);
      if (!resolvedVersion) continue;
      
      const results = await findAllDependencyPaths(
        depName,
        resolvedVersion.version,
        targetDependency,
        depth + 1,
        new Set(visited)
      );
      
      // Add current package to the path of all found results
      for (const result of results) {
        result.path.unshift(packageName);
        allPaths.push(result);
      }
    } catch (e) {
      // Skip dependencies that can't be resolved
      continue;
    }
  }
  
  return allPaths;
}

/**
 * Checks if the minimum version satisfies ALL dependency paths
 * @param {string} packageName - The package to check
 * @param {string} version - The version of the package
 * @param {string} targetDependency - The dependency we're looking for
 * @param {string} minVersion - The minimum version required
 * @returns {Promise<Object>} - Compatibility result with all paths
 */
async function checkAllPathsCompatible(packageName, version, targetDependency, minVersion) {
  const allPaths = await findAllDependencyPaths(packageName, version, targetDependency);
  
  if (allPaths.length === 0) {
    return { 
      compatible: false, 
      reason: 'No dependency found',
      paths: []
    };
  }
  
  // Check if minVersion satisfies ALL ranges
  const incompatiblePaths = [];
  const compatiblePaths = [];
  
  for (const path of allPaths) {
    if (semver.satisfies(minVersion, path.versionRange)) {
      compatiblePaths.push(path);
    } else {
      incompatiblePaths.push(path);
    }
  }
  
  if (incompatiblePaths.length > 0) {
    return { 
      compatible: false, 
      reason: 'Some paths have incompatible version ranges',
      incompatiblePaths,
      compatiblePaths,
      allPaths
    };
  }
  
  return { 
    compatible: true, 
    paths: allPaths,
    allPaths
  };
}

/**
 * Checks if a version range could satisfy the minimum version requirement
 */
function couldSatisfyMinVersion(versionRange, minVersion) {
  try {
    // Check if the minimum version satisfies the range
    if (semver.satisfies(minVersion, versionRange)) {
      return true;
    }
    
    // Check if the minimum satisfiable version from the range is >= minVersion
    const minSatisfying = semver.minVersion(versionRange);
    if (minSatisfying && semver.gte(minSatisfying, minVersion)) {
      return true;
    }
    
    return false;
  } catch (e) {
    return false;
  }
}

/**
 * Displays the dependency analysis summary
 */
function displayDependencyAnalysis(targetPackage, version, dependencyPackage, minVersion, result, showAllPaths) {
  const allPaths = result.allPaths || result.paths || [];
  
  if (result.compatible) {
    console.log(chalk.green.bold(`\n✅ Found: ${targetPackage}@${chalk.cyan(version)}`));
    
    // Group paths by version range to show deduplicated info
    const rangeGroups = new Map();
    for (const path of allPaths) {
      if (!rangeGroups.has(path.versionRange)) {
        rangeGroups.set(path.versionRange, []);
      }
      rangeGroups.get(path.versionRange).push(path);
    }
    
    // Summary view (default)
    console.log(chalk.green(`\n📊 Dependency Analysis for ${chalk.cyan(dependencyPackage)}@${chalk.yellow(minVersion)}:`));
    console.log(chalk.green(`  └─ Found ${chalk.bold(allPaths.length)} dependency path${allPaths.length > 1 ? 's' : ''}, all compatible:`));
    
    if (showAllPaths) {
      // Detailed view: show all individual paths
      console.log();
      for (let i = 0; i < allPaths.length; i++) {
        const path = allPaths[i];
        const isLast = i === allPaths.length - 1;
        const prefix = isLast ? '     └─' : '     ├─';
        const fullPath = [...path.path, dependencyPackage].join(chalk.gray(' → '));
        console.log(chalk.green(`${prefix} [Depth ${path.depth}] ${fullPath}: ${chalk.yellow(path.versionRange)} ✅`));
      }
    } else {
      // Compact view: show grouped by version range
      const ranges = Array.from(rangeGroups.entries());
      for (let i = 0; i < ranges.length; i++) {
        const [range, paths] = ranges[i];
        const isLast = i === ranges.length - 1;
        const prefix = isLast ? '     └─' : '     ├─';
        
        if (paths.length === 1) {
          const fullPath = [...paths[0].path, dependencyPackage].join(chalk.gray(' → '));
          console.log(chalk.green(`${prefix} ${fullPath}: ${chalk.yellow(range)} ✅`));
        } else {
          console.log(chalk.green(`${prefix} ${chalk.yellow(range)} ${chalk.gray(`(${paths.length} paths)`)} ✅`));
          if (showAllPaths) {
            for (const path of paths) {
              const fullPath = [...path.path, dependencyPackage].join(chalk.gray(' → '));
              console.log(chalk.green(`        └─ ${fullPath}`));
            }
          }
        }
      }
    }
    
    console.log(chalk.green(`\n  ✅ All paths allow ${chalk.cyan(dependencyPackage)}@${chalk.yellow(minVersion)}`));
  } else {
    // Incompatible - always show details
    console.log(chalk.red(`\n❌ Checking: ${targetPackage}@${chalk.cyan(version)}`));
    console.log(chalk.red(`\n📊 Dependency Analysis for ${chalk.cyan(dependencyPackage)}@${chalk.yellow(minVersion)}:`));
    
    if (allPaths.length === 0) {
      console.log(chalk.red(`  └─ No dependency found`));
    } else {
      const compatCount = result.compatiblePaths?.length || 0;
      const incompatCount = result.incompatiblePaths?.length || 0;
      
      console.log(chalk.red(`  └─ Found ${allPaths.length} dependency path${allPaths.length > 1 ? 's' : ''}, ${incompatCount} INCOMPATIBLE:`));
      console.log();
      
      // Show incompatible paths first
      if (result.incompatiblePaths) {
        for (const path of result.incompatiblePaths) {
          const fullPath = [...path.path, dependencyPackage].join(chalk.gray(' → '));
          console.log(chalk.red(`     ├─ ${fullPath}: ${chalk.yellow(path.versionRange)} ❌ (conflicts!)`));
        }
      }
      
      // Then show compatible paths
      if (result.compatiblePaths && result.compatiblePaths.length > 0) {
        for (const path of result.compatiblePaths) {
          const fullPath = [...path.path, dependencyPackage].join(chalk.gray(' → '));
          console.log(chalk.green(`     ├─ ${fullPath}: ${chalk.yellow(path.versionRange)} ✅`));
        }
      }
      
      console.log(chalk.red(`\n  ❌ Incompatible: ${result.reason}`));
      console.log(chalk.gray(`  Continuing search...`));
    }
  }
  console.log();
}

/**
 * Finds the earliest version of a package that has at least a certain version of a dependency
 * (including transitive dependencies)
 */
async function findEarliestVersion(targetPackage, dependencyPackage, minDependencyVersion, minTargetVersion = null, showAllPaths = false) {
  console.log(chalk.blue.bold(`\n🔍 Searching for earliest version of "${chalk.cyan(targetPackage)}" with "${chalk.cyan(dependencyPackage)}" >= ${chalk.green(minDependencyVersion)}...`));
  console.log(chalk.gray(`(Checking all dependency paths for compatibility)\n`));
  
  // Get all versions of the target package
  const versions = getPackageVersions(targetPackage);
  
  // Sort versions in ascending order (oldest first)
  const sortedVersions = versions.sort((a, b) => semver.compare(a, b));
  
  // Filter versions based on minimum target version if specified
  let filteredVersions = sortedVersions;
  if (minTargetVersion) {
    filteredVersions = sortedVersions.filter(v => {
      try {
        return semver.gte(v, minTargetVersion);
      } catch (e) {
        return false;
      }
    });
    console.log(chalk.yellow(`📦 Found ${sortedVersions.length} versions of ${targetPackage}`));
    console.log(chalk.yellow(`🎯 Filtering to ${filteredVersions.length} versions (>= ${minTargetVersion})`));
  } else {
    console.log(chalk.yellow(`📦 Found ${sortedVersions.length} versions of ${targetPackage}`));
  }
  
  if (filteredVersions.length === 0) {
    console.log(chalk.red(`\n❌ No versions found >= ${minTargetVersion}\n`));
    return null;
  }
  
  console.log(chalk.gray(`⏳ Checking each version (this may take a while)...\n`));
  
  // Check each version starting from the earliest
  for (let i = 0; i < filteredVersions.length; i++) {
    const version = filteredVersions[i];
    
    if (filteredVersions.length <= 10 || (filteredVersions.length > 10 && i % 10 === 0)) {
      console.log(chalk.gray(`⏳ Progress: ${i + 1}/${filteredVersions.length} versions checked...`));
    }
    
    const result = await checkAllPathsCompatible(
      targetPackage,
      version,
      dependencyPackage,
      minDependencyVersion
    );
    
    if (result.compatible) {
      displayDependencyAnalysis(targetPackage, version, dependencyPackage, minDependencyVersion, result, showAllPaths);
      
      return {
        version,
        paths: result.paths,
        allPaths: result.allPaths
      };
    }
  }
  
  console.log(chalk.red.bold(`\n❌ No version of ${targetPackage} found with ${dependencyPackage} >= ${minDependencyVersion}\n`));
  return null;
}

/**
 * Parses a package argument in the format "package@version" or "package"
 * @param {string} arg - The argument to parse
 * @returns {{name: string, version: string|null}} - Parsed package name and version
 */
function parsePackageArg(arg) {
  const lastAtIndex = arg.lastIndexOf('@');
  
  // Handle scoped packages like @babel/core@7.0.0
  if (arg.startsWith('@')) {
    if (lastAtIndex > 0) {
      return {
        name: arg.substring(0, lastAtIndex),
        version: arg.substring(lastAtIndex + 1)
      };
    } else {
      return {
        name: arg,
        version: null
      };
    }
  }
  
  // Handle regular packages
  if (lastAtIndex > 0) {
    return {
      name: arg.substring(0, lastAtIndex),
      version: arg.substring(lastAtIndex + 1)
    };
  }
  
  return {
    name: arg,
    version: null
  };
}

// Parse command line arguments
const args = process.argv.slice(2);

// Extract flags
const flags = {
  allPaths: args.includes('--all-paths')
};

// Remove flags from args
const packageArgs = args.filter(arg => !arg.startsWith('--'));

if (packageArgs.length < 2) {
  console.log(chalk.blue.bold('\n📦 NPM Version Finder\n'));
  console.log(chalk.yellow('Usage:'));
  console.log(chalk.white('  node find-version.js <target-package[@version]> <dependency-package@min-version> [options]'));
  console.log(chalk.gray('\nExamples:'));
  console.log(chalk.white('  node find-version.js express body-parser@1.20.0'));
  console.log(chalk.white('  node find-version.js express@4.21.2 body-parser@1.20.0'));
  console.log(chalk.white('  node find-version.js react-scripts@5.0.1 rollup@2.79.2 --all-paths'));
  console.log(chalk.white('  npm start express@4.21.2 body-parser@1.20.0'));
  console.log(chalk.gray('\nArguments:'));
  console.log(chalk.white('  <target-package[@version]>        The package to search in (optional: minimum version to check from)'));
  console.log(chalk.white('  <dependency-package@min-version>  The dependency to find with minimum version'));
  console.log(chalk.gray('\nOptions:'));
  console.log(chalk.white('  --all-paths                       Show all individual dependency paths (verbose mode)'));
  console.log(chalk.gray('\nDescription:'));
  console.log(chalk.white('  Finds the earliest version of <target-package> where ALL dependency paths'));
  console.log(chalk.white('  to <dependency-package> are compatible with the minimum version specified.'));
  console.log(chalk.white('  Optionally specify a minimum version for <target-package> to reduce search time.'));
  console.log(chalk.gray('  (Searches through all dependencies including transitive dependencies)\n'));
  process.exit(1);
}

const targetPackageArg = parsePackageArg(packageArgs[0]);
const dependencyPackageArg = parsePackageArg(packageArgs[1]);

const targetPackage = targetPackageArg.name;
const minTargetVersion = targetPackageArg.version;
const dependencyPackage = dependencyPackageArg.name;
const minDependencyVersion = dependencyPackageArg.version;

// Validate that dependency package has a version specified
if (!minDependencyVersion) {
  console.error(chalk.red(`❌ Error: Dependency package must include a version (e.g., ${dependencyPackage}@1.0.0)`));
  process.exit(1);
}

// Validate version formats
if (!semver.valid(semver.coerce(minDependencyVersion))) {
  console.error(chalk.red(`❌ Error: Invalid dependency version format: ${minDependencyVersion}`));
  process.exit(1);
}

if (minTargetVersion && !semver.valid(semver.coerce(minTargetVersion))) {
  console.error(chalk.red(`❌ Error: Invalid target package version format: ${minTargetVersion}`));
  process.exit(1);
}

// Run the search
(async () => {
  try {
    const result = await findEarliestVersion(
      targetPackage, 
      dependencyPackage, 
      minDependencyVersion, 
      minTargetVersion,
      flags.allPaths
    );
    
    if (result) {
      console.log(chalk.blue.bold('📊 Summary:'));
      console.log(chalk.blue(`  Package: ${chalk.cyan(targetPackage)}@${chalk.cyan(result.version)}`));
      console.log(chalk.blue(`  Dependency Paths: ${chalk.yellow(result.allPaths.length)}`));
      
      // Group by depth
      const depthGroups = new Map();
      for (const path of result.allPaths) {
        if (!depthGroups.has(path.depth)) {
          depthGroups.set(path.depth, []);
        }
        depthGroups.get(path.depth).push(path);
      }
      
      const depths = Array.from(depthGroups.keys()).sort((a, b) => a - b);
      const depthSummary = depths.map(d => {
        const count = depthGroups.get(d).length;
        return d === 0 ? `${count} direct` : `${count} at depth ${d}`;
      }).join(', ');
      
      console.log(chalk.blue(`  Path Types: ${depthSummary}`));
      console.log();
      process.exit(0);
    } else {
      process.exit(1);
    }
  } catch (error) {
    console.error(chalk.red(`\n❌ Error: ${error.message}`));
    console.error(chalk.gray(error.stack));
    process.exit(1);
  }
})();

