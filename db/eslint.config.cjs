// db/ is the only place allowed to touch Postgres adapters; it must not import server/.
module.exports = [
  ...require('../eslint.config.base.cjs'),
  {
    rules: {
      'no-restricted-imports': ['error', { patterns: [{ group: ['**/server/**', 'las-flores-server', 'las-flores-server/**'], message: 'db/ must not import server/ (server depends on db, not the reverse).' }] }],
    },
  },
];
