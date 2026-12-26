'use client';
import { useState } from 'react';
import Copy from './Copy';
import { address, aiTools } from '../mcp/clients.mjs';

type Tool = { id: string; name: string; steps: string[]; copy: string; what: string; note?: string };

// One tool at a time. Without scripts and before a choice there is the address, which is all that every other tool needs.
export default function AiTools() {
  const [id, setId] = useState('');
  const tool = (aiTools as Tool[]).find((one) => one.id === id);
  return (
    <div className="ai-tools">
      <label>
        Which AI tool do you use?
        <select value={id} onChange={(e) => setId(e.target.value)}>
          <option value="">Something else</option>
          {(aiTools as Tool[]).map((one) => (
            <option key={one.id} value={one.id}>
              {one.name}
            </option>
          ))}
        </select>
      </label>
      {tool ? (
        <>
          <h3>How to add it to {tool.name}</h3>
          <ol>
            {tool.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          <Copy key={id} text={tool.copy} label={`Copy ${tool.what}`} />
          {tool.note && <p>{tool.note}</p>}
        </>
      ) : (
        <>
          <h3>Any other tool</h3>
          <p>Add a remote MCP server (“streamable HTTP”) with this address. It doesn’t need a login.</p>
          <Copy key="other" text={address} label="Copy the address" />
        </>
      )}
    </div>
  );
}
