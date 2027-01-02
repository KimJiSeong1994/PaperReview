export interface CurriculumSummary {
  id: string;
  name: string;
  university: string;
  instructor: string;
  difficulty: 'beginner' | 'intermediate' | 'advanced';
  prerequisites: string[];
  description: string;
  url: string;
  total_papers: number;
  total_modules: number;
  is_preset?: boolean;
  owner?: string | null;
  forked_from?: string | null;
  has_share?: boolean;
  /** Papers this signed-in reader marked read. */
  read_count?: number;
  /** Module titles in week order. */
  module_titles?: string[];
}

export interface CurriculumPaper {
  id: string;
  title: string;
  authors: string[];
  year: number;
  venue: string;
  arxiv_id?: string | null;
  doi?: string | null;
  category: 'required' | 'optional' | 'supplementary';
  context: string;
}

export interface CurriculumTopic {
  id: string;
  title: string;
  papers: CurriculumPaper[];
}

export interface CurriculumModule {
  id: string;
  week: number;
  title: string;
  description: string;
  topics: CurriculumTopic[];
}

export interface CurriculumReferenceCourse {
  university: string;
  course_code: string;
  course_name: string;
  url?: string;
}

export interface CurriculumCourse extends CurriculumSummary {
  modules: CurriculumModule[];
  reference_courses?: CurriculumReferenceCourse[];
}

export interface CurriculumProgress {
  course_id: string;
  read_papers: string[];
  total_papers: number;
  progress_percent: number;
  updated_at: string | null;
}
