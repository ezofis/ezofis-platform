/**
 * Keys the sign-up profile answers are saved under (catalog.UserTenants.PreQuestionsJson).
 * They are the original question texts, so changing one breaks reading answers already saved.
 */
export const PROFILE_QUESTION = {
  companySize: 'How Big Is Your Company?',
  department: 'Which Department Do You Work In?',
  industry: 'Which industry is your company?',
  role: "What's Your Role?",
} as const
