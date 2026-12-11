import { appConfig } from './config.js';
import { openDatabase } from './db/database.js';
import { seedDatabase } from './db/seed.js';
import { createApp } from './app.js';

const db = openDatabase(appConfig.databasePath);
seedDatabase(db);

const app = createApp(db);

app.listen(appConfig.port, () => {
  console.log(`BuyNow Backend listening on http://localhost:${appConfig.port}`);
});
