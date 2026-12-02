// Unit tests only (pure logic). DB-backed suites live in server/tests/integration (shared Postgres + schema lock).
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/src'],
  testMatch: ['**/*.test.ts'],
  passWithNoTests: false,
  clearMocks: true,
  restoreMocks: true,
  moduleNameMapper: {
    '^@las-flores/shared$': '<rootDir>/../shared/src/index.ts',
    '^@las-flores/infra$': '<rootDir>/../infra/src/index.ts',
    '^@las-flores/api-contracts$': '<rootDir>/../api/contracts/src/index.ts',
    '^@las-flores/api-planning$': '<rootDir>/../api/planning/src/index.ts',
    '^@las-flores/api-runtime$': '<rootDir>/../api/runtime/src/index.ts',
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
  transform: { '^.+\\.tsx?$': ['ts-jest', { tsconfig: { module: 'CommonJS', moduleResolution: 'node', esModuleInterop: true, isolatedModules: true } }] },
};
