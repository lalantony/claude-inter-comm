import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createIntercommServer } from './server.js';

const sessionId = process.env['CLAUDE_CODE_SESSION_ID'] ?? process.env['CLAUDE_SESSION_ID'] ?? '';
const server = createIntercommServer(sessionId);
await server.connect(new StdioServerTransport());
console.error(`[intercomm] MCP server up — session ${sessionId || '(unknown)'}`);
