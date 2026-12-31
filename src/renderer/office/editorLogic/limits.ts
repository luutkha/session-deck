// Office Setup screen: the length caps the renderer mirrors from main's config file (D120). The renderer may not
// import src/main, so these must stay equal to src/main/office/officeConfigFile.ts: a form that accepts a value main
// refuses would fail only after a save round-trip.

// The renderer may not import src/main, so these mirror src/main/office/officeConfigFile.ts. Keep them equal: a form that
// accepts a value main refuses would fail only after a save round-trip.
/** Mirrors TEMPLATE_TITLE_MAX in src/main/office/officeConfigFile.ts. */
export const TEMPLATE_TITLE_MAX = 60

/** Mirrors TEMPLATE_SUMMARY_MAX in src/main/office/officeConfigFile.ts. */
export const TEMPLATE_SUMMARY_MAX = 200

/** Mirrors TEMPLATE_PROMPT_MAX in src/main/office/officeConfigFile.ts. */
export const TEMPLATE_PROMPT_MAX = 12000

/** Mirrors DEV_INSTRUCTIONS_MAX in src/main/office/officeConfigFile.ts. */
export const DEV_INSTRUCTIONS_MAX = 4000

/** Mirrors REPO_COMMAND_MAX in src/main/office/officeConfigFile.ts. D120 */
export const REPO_COMMAND_MAX = 1000

/** Mirrors COPY_FILES_MAX in src/main/office/officeConfigFile.ts. D120 */
export const COPY_FILES_MAX = 20

/** Mirrors COPY_FILE_PATH_MAX in src/main/office/officeConfigFile.ts. D120 */
export const COPY_FILE_PATH_MAX = 260

/** Mirrors isMaxParallelDevelopers in src/main/office/officeConfigFile.ts (0 = no cap). D120 */
export const MAX_PARALLEL_DEVELOPERS_MAX = 20

/** Mirrors MAX_MODEL_CHARS in src/main/office/officeConfigFile.ts. */
export const DEVELOPER_MODEL_MAX = 80
