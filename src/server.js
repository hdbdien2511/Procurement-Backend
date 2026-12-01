const { app } = require('./app');
const { config } = require('./config');

app.listen(config.port, () => {
  console.log(`API listening on :${config.port}`);
});
