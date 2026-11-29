// db/jest.config.cjs
// Jest configuration for the db package (mirrors api/runtime).

module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/src'],
  testMatch: ['**/*.test.ts'],
  // Fails when no tests exist (passWithNoTests stays off) so a silent no-op can't return.
  passWithNoTests: false,
  // Same hygiene as server/jest.config.js (AGENTS.md §Test isolation rule 6).
  clearMocks: true,
  restoreMocks: true,
  moduleNameMapper: {
    // Resolve workspace packages from source so tests don't depend on dist/ (ESM).
    '^@las-flores/api-contracts$': '<rootDir>/../api/contracts/src/index.ts',
    '^@las-flores/api-planning$': '<rootDir>/../api/planning/src/index.ts',
    '^@las-flores/shared$': '<rootDir>/../shared/src/index.ts',
    // NOTE: backslashes doubled — see api/contracts/jest.config.cjs.
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
  collectCoverageFrom: ['src/**/*.ts'],
  coverageDirectory: 'coverage',
  coverageReporters: ['text', 'lcov'],
  verbose: true,
};
