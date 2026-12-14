module.exports = {
    "env": {
        "browser": true,
        "es2021": true
    },
    "extends": [
      "eslint:recommended",
      "@typhonjs-fvtt/eslint-config-foundry.js",
      "plugin:import/errors",
      "plugin:import/warnings"
    ],
    "plugins": ["import"],
    "overrides": [
    ],
    "parserOptions": {
        "ecmaVersion": "latest",
        "sourceType": "module"
    },
    "rules": {
      "prefer-const": 2,
      "no-return-await": "error"
    }
}
