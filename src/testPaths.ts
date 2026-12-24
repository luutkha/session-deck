// Test-only helper: Windows-style fixture paths ('C:\src\shop', 'C:/wt/ada') become this system's absolute paths, so
// suites written on Windows run the same on macOS/Linux ('/src/shop', '/wt/ada'). On Windows the path is unchanged.
export function W(path: string): string {
  if (process.platform === 'win32') return path
  return path.replace(/^[A-Za-z]:/, '').replace(/\\/g, '/')
}
