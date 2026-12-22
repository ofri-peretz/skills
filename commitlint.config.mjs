export default {
  extends: ['@commitlint/config-conventional'],
  rules: {
    'scope-enum': [2, 'always', ['ai-sdlc', 'craft', 'ci', 'deps', 'docs', 'workspace']],
    'body-max-line-length': [0],
    'footer-max-line-length': [0],
  },
};
