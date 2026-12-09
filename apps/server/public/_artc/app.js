// Entry point of the web app. Kept separate so that pages importing the shell never start it a second time.
import { showError } from './lib.js';
import { start } from './shell.js';

start().catch(showError);
