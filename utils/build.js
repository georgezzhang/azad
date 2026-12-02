/* Copyright(c) 2025 Philip Mulcahy. */

const webpack = require('webpack');
const config = require('../webpack.config');

webpack(process.argv.includes('--tests') ? config.tests : config.chrome,
  (error, stats) => {
    if (error) {
      console.error(error);
      process.exitCode = 1;
      return;
    }
    console.log(stats.toString({ modules: false }));
    if (stats.hasErrors()) {
      process.exitCode = 1;
    }
  }
);
