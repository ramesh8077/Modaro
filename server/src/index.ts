import app from './app.js';
import { config } from './config.js';
import { connect } from './models.js';

const server = app.listen(config.port, () => {
  console.log(`Modaro API listening on ${config.port}`);
});

connect(config.mongo).catch((error) => {
  console.warn('MongoDB unavailable; enquiry email API remains available, booking features require MongoDB.', error?.code || error?.message);
});
