/* Copyright(c) 2018-2021 Philip Mulcahy. */

const path = require('node:path');
const { IgnorePlugin } = require('webpack');
const CopyPlugin = require('copy-webpack-plugin');
const MinimizerPlugin = require('minimizer-webpack-plugin');
const { description, version } = require('./package.json');

const common = {
  devtool: false,
  resolve: { extensions: ['.ts', '.js'] },
};

const chrome = {
  ...common,
  target: 'web',
  mode: 'production',
  entry: {
    inject: './src/js/inject.ts',
    background: './src/js/background.ts',
    control: './src/js/control.ts',
  },
  output: {
    path: path.join(__dirname, 'build'),
    filename: '[name].bundle.js',
    clean: true,
  },
  resolve: {
    ...common.resolve,
    alias: { jsdom: false, jquery$: require.resolve('jquery/dist/jquery.slim.js') },
  },
  module: {
    rules: [{
      test: /\.ts$/,
      exclude: /node_modules/,
      loader: 'ts-loader',
      options: { configFile: 'tsconfig.build.json' },
    }],
  },
  optimization: {
    minimizer: [new MinimizerPlugin({
      minimizerOptions: { compress: { drop_console: true } },
    })],
  },
  plugins: [
    new IgnorePlugin({ resourceRegExp: /^\.\/locale$/, contextRegExp: /moment$/ }),
    new CopyPlugin({
      patterns: [
        {
          from: 'src/manifest.json',
          transform(content) {
            return JSON.stringify({
              description,
              version,
              ...JSON.parse(content.toString()),
            }, null, 2);
          },
        },
        { from: 'node_modules/datatables.net-dt/css/dataTables.dataTables.min.css' },
        { from: 'src/html/popup.html' },
        { from: 'src/img/icon128.png' },
        { from: 'src/img/icon48.png' },
        { from: 'src/styles/datatables_override.css' },
        { from: 'src/styles/inject.css' },
        { from: 'src/styles/popup.css' },
        { from: 'LICENSE' },
      ],
    }),
  ],
};

const tests = {
  ...common,
  target: 'node',
  mode: 'development',
  entry: { nodejs_tests: './src/tests/order_scraping/order_scrape.test.ts' },
  output: {
    path: path.join(__dirname, 'build-node'),
    filename: '[name].bundle.js',
    clean: true,
  },
  // Node resolves this test-only dependency at runtime.
  externals: { jsdom: 'commonjs jsdom' },
  module: {
    rules: [{ test: /\.ts$/, exclude: /node_modules/, loader: 'ts-loader' }],
  },
};

module.exports = { chrome, tests };
