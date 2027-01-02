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
  /** Where a preset stands on the way: a base, one field's course, or a topic across courses. */
  track?: 'foundation' | 'field' | 'topic';
  /** The field's Korean name, such as "그래프". */
  field?: string;
  /** Presets to take first. */
  after?: string[];
  required_papers?: number;
  required_read?: number;
  /** First and last publication year of the papers. */
  years?: [number, number];
  /** The real courses a generated one was built from. */
  references?: string[];
  created_at?: string;
  share_expires_at?: string;
  share_expired?: boolean;
  /** Papers not marked here that this reader already read in another course. */
  read_elsewhere?: number;
  /** Papers a preset has in common with the reader's own courses. */
  shared_with_mine?: number;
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
