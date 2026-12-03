import { useState } from 'react';

import { AdminPage, AdminTabPanel, AdminTabs } from '../crm/workspace-admin/layout';
import StagesPage from './StagesPage';
import TagsPage from './TagsPage';

export type StagesAndTagsTab = 'stages' | 'tags';

interface Props {
  defaultTab?: StagesAndTagsTab;
}

const StagesAndTagsPage = ({ defaultTab = 'stages' }: Props) => {
  const [activeTab, setActiveTab] = useState<StagesAndTagsTab>(defaultTab);

  return (
    <AdminPage
      title="Stages & tags"
      description="Stages say where a lead sits in your pipeline. Tags say what is true about it."
      tabs={
        <AdminTabs
          id="stages-and-tags"
          label="Stages and tags"
          value={activeTab}
          onChange={setActiveTab}
          tabs={[
            { value: 'stages', label: 'Pipeline stages', icon: 'kanban' },
            { value: 'tags', label: 'Lead tags', icon: 'tag' },
          ]}
        />
      }
    >
      <AdminTabPanel id="stages-and-tags" value={activeTab}>
        {activeTab === 'stages' ? <StagesPage embedded /> : <TagsPage embedded />}
      </AdminTabPanel>
    </AdminPage>
  );
};

export default StagesAndTagsPage;
