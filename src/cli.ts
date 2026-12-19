#!/usr/bin/env node

const message = {
  schema: "codeview/v1",
  command: "help",
  status: 200,
  data: {
    message: "Codeview CLI scaffold. Commands are not implemented yet.",
  },
};

process.stdout.write(`${JSON.stringify(message)}\n`);
