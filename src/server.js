import { createApp } from './app.js';
import { config } from './config.js';

createApp().listen(config.port, () => {
  console.log(`TMPBase Node API listening on ${config.appUrl}`);
});
