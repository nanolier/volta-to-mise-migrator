#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';

/**
 * Recursively find directories containing package.json starting from the execution path
 * Excludes node_modules
 */
function findPackageJsonDirs(startDir) {
  const results = [];

  function traverse(dir) {
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });

      // Check if package.json exists
      const hasPackageJson = entries.some(
        (entry) => entry.isFile() && entry.name === 'package.json',
      );

      if (hasPackageJson) {
        results.push(dir);
      }

      // Recursively traverse subdirectories (excluding node_modules)
      for (const entry of entries) {
        if (entry.isDirectory() && entry.name !== 'node_modules') {
          traverse(path.join(dir, entry.name));
        }
      }
    } catch (err) {
      // Ignore permission errors etc.
      console.warn(`Warning: Cannot access ${dir}:`, err.message);
    }
  }

  traverse(startDir);
  return results;
}

/**
 * Find the root (topmost parent) directory
 */
function findRootDir(dirs) {
  if (!dirs.length) return null;

  // The shortest path is the topmost directory
  return dirs.reduce((shortest, current) =>
    current.length < shortest.length ? current : shortest,
  );
}

/**
 * Read Volta configuration from package.json
 */
function readVoltaConfig(dir) {
  const packageJsonPath = path.join(dir, 'package.json');

  try {
    const content = fs.readFileSync(packageJsonPath, 'utf-8');
    const pkg = JSON.parse(content);
    return pkg.volta ?? null;
  } catch (err) {
    console.warn(`Warning: Cannot read ${packageJsonPath}:`, err.message);
    return null;
  }
}

/**
 * Convert Volta configuration to Mise TOML format
 */
function voltaToMiseToml(voltaConfig) {
  const tools = ['node', 'pnpm', 'yarn', 'npm']
    .filter((tool) => voltaConfig[tool])
    .map((tool) => `${tool} = "${voltaConfig[tool]}"`);

  return tools.length > 0 ? `[tools]\n${tools.join('\n')}\n` : '';
}

/**
 * Generate or update mise.toml
 */
function writeMiseToml(dir, voltaConfig) {
  const miseTomlPath = path.join(dir, 'mise.toml');
  const tomlContent = voltaToMiseToml(voltaConfig);

  if (!tomlContent) {
    console.log(`Skipping ${dir}: No Volta tools found`);
    return false;
  }

  fs.writeFileSync(miseTomlPath, tomlContent, 'utf-8');
  console.log(`✓ Created ${miseTomlPath}`);
  return true;
}

/**
 * Remove Volta configuration from package.json
 */
function removeVoltaFromPackageJson(dir) {
  const packageJsonPath = path.join(dir, 'package.json');

  try {
    const content = fs.readFileSync(packageJsonPath, 'utf-8');
    const pkg = JSON.parse(content);

    if (!pkg.volta) {
      return false;
    }

    delete pkg.volta;

    // Format with 2-space indent and write
    fs.writeFileSync(packageJsonPath, JSON.stringify(pkg, null, 2) + '\n', 'utf-8');
    console.log(`  ✓ Removed volta config from ${packageJsonPath}`);
    return true;
  } catch (err) {
    console.warn(`  Warning: Cannot update ${packageJsonPath}:`, err.message);
    return false;
  }
}

/**
 * Get Volta configuration from parent directory (traverses up to the execution path)
 */
function getParentVoltaConfig(dir, execPath, allDirs) {
  let currentDir = path.dirname(dir);

  // Don't traverse above execPath
  while (currentDir.startsWith(execPath)) {
    if (allDirs.includes(currentDir)) {
      const voltaConfig = readVoltaConfig(currentDir);
      if (voltaConfig) {
        return voltaConfig;
      }
    }

    const parentDir = path.dirname(currentDir);
    if (parentDir === currentDir) break; // Reached root
    currentDir = parentDir;
  }

  return null;
}

/**
 * Check if two Volta configurations are the same
 */
function isSameVoltaConfig(config1, config2) {
  if (!config1 || !config2) return false;

  return (
    config1.node === config2.node &&
    config1.pnpm === config2.pnpm &&
    config1.yarn === config2.yarn &&
    config1.npm === config2.npm
  );
}

/**
 * Process directory and determine if mise.toml should be created
 */
function processDirectory(dir, rootDir, execPath, allDirs) {
  const voltaConfig = readVoltaConfig(dir);

  if (!voltaConfig) {
    console.log(`Skipping ${dir}: No Volta config found`);
    return { shouldCreateMise: false, voltaConfig: null };
  }

  // Always create for root directory
  if (dir === rootDir) {
    return { shouldCreateMise: true, voltaConfig };
  }

  // Compare with parent directory configuration
  const parentVoltaConfig = getParentVoltaConfig(dir, execPath, allDirs);

  if (isSameVoltaConfig(voltaConfig, parentVoltaConfig)) {
    console.log(`Skipping ${dir}: Same as parent config`);
    return { shouldCreateMise: false, voltaConfig };
  }

  // Create if different from parent
  return { shouldCreateMise: true, voltaConfig };
}

/**
 * Main process
 */
function main() {
  const execPath = process.cwd();
  const removeVolta = process.argv.includes('--remove-volta');

  console.log(`Starting Volta to Mise migration from: ${execPath}`);
  switch (removeVolta) {
    case true:
      console.log('Option: --remove-volta enabled (will remove volta config from package.json)\n');
      break;
    case false:
      console.log();
      break;
  }

  // 1. Recursively find directories with package.json
  console.log('Searching for package.json files...');
  const allDirs = findPackageJsonDirs(execPath);
  console.log(`Found ${allDirs.length} directories with package.json\n`);

  if (allDirs.length === 0) {
    console.log('No package.json found. Exiting.');
    return;
  }

  // 2. Find the root directory
  const rootDir = findRootDir(allDirs);
  console.log(`Root directory: ${rootDir}\n`);

  // 3. Sort directories by hierarchy (shallow to deep)
  const sortedDirs = [...allDirs].sort((a, b) => a.length - b.length);

  // 4. Process each directory and generate mise.toml
  const dirsWithVolta = sortedDirs
    .map((dir) => {
      const { shouldCreateMise, voltaConfig } = processDirectory(dir, rootDir, execPath, allDirs);

      if (voltaConfig && shouldCreateMise) {
        writeMiseToml(dir, voltaConfig);
      }

      return voltaConfig ? dir : null;
    })
    .filter(Boolean);

  // 5. If --remove-volta is specified, remove volta config after generating all mise.toml files
  if (removeVolta && dirsWithVolta.length > 0) {
    console.log('\nRemoving volta config from package.json files...');

    const removedCount = dirsWithVolta.filter((dir) => removeVoltaFromPackageJson(dir)).length;

    console.log(`\n✓ Removed volta config from ${removedCount} package.json file(s)`);
  }

  console.log('\nMigration completed!');
}

main();
