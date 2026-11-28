// D103: Jarvis's two Office tools. Jarvis builds the Office advisers' knowledge hubs from a folder: it calls
// office_build_knowledge to learn where every role's notes go (and to mark the build as running), scans the folder with
// its own file tools, writes the notes, then calls office_knowledge_done. Office is created after Jarvis, so it is
// looked up at call time.
import type { OfficeKnowledgeApi } from '../office/officeContract'
import type { McpTool } from './mcpProtocol'
import { schema, text } from './toolArgs'

const SUMMARY_MAX = 2000

export function createOfficeJarvisTools(office: () => OfficeKnowledgeApi | undefined): readonly McpTool[] {
  const api = (): OfficeKnowledgeApi => {
    const found = office()
    if (found === undefined) throw new Error('Office mode is not running.')
    return found
  }
  return [
    {
      name: 'office_build_knowledge',
      description:
        "Starts building the Office advisers' knowledge hubs from a project folder and returns your instructions: which folder to scan, every adviser's hub folder and what that role needs to know. Follow them: read the project with your own file tools, write the notes as markdown files, then call office_knowledge_done. Use it when the user asks to build, import or refresh the office knowledge from a folder.",
      inputSchema: schema({ folder: { type: 'string', description: 'Absolute path of the project folder to scan.' } }, ['folder']),
      run: async (args) => api().startBuild(text(args, 'folder').trim())
    },
    {
      name: 'office_knowledge_done',
      description:
        'Records that you finished writing the Office knowledge hubs for a folder, with a short summary of what you wrote for which role. Call it once, after every hub file is written.',
      inputSchema: schema(
        {
          folder: { type: 'string', description: 'The folder you scanned (same as office_build_knowledge).' },
          summary: { type: 'string', description: 'One short paragraph: which notes you wrote for which adviser.' }
        },
        ['folder', 'summary']
      ),
      run: async (args) => api().finishBuild(text(args, 'folder').trim(), text(args, 'summary').trim().slice(0, SUMMARY_MAX))
    }
  ]
}
