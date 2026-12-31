declare namespace NodeJS {
  interface ProcessEnv {
    TARGETS_PARAMETER_NAME: string;
    SHOPPING_BASE_URL: string;
    SHOPPING_PARAMETER_NAME: string;
    SCHEDULER_BASE_URL: string;
    SCHEDULER_PARAMETER_NAME: string;

    CUSTOM_DOMAIN: string;
    CHATGPT_CLIENT_ID: string;
    GEMINI_CLIENT_ID: string;
    LOCAL_SUB: string;
    LOCAL_SCOPES: string;
  }
}
