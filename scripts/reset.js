'use strict';
// Wipes local data (database + pretend-app state) so the next start begins fresh.
const fs = require('fs'); const path = require('path');
const dir = path.join(__dirname, '..', 'data');
if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
console.log('Local data cleared. Run "npm start" to begin again with the sample data.');
