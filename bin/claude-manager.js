#!/usr/bin/env node
/**
 * npm `bin` entry. Loads the bundled CLI, or explains how to build it when the
 * repo has been cloned but not built yet.
 */
'use strict'

const { existsSync } = require('fs')
const { join } = require('path')

const bundle = join(__dirname, '..', 'out', 'cli', 'claude-manager.cjs')

if (!existsSync(bundle)) {
  process.stderr.write(
    'claude-manager is not built yet.\n' + '  Run: npm run build:cli\n'
  )
  process.exit(1)
}

require(bundle)
