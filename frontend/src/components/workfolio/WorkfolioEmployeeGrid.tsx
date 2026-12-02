import React from "react";
import { WorkfolioEmployee } from "../../types/workfolio";
import WorkfolioEmployeeCard from "./WorkfolioEmployeeCard";

interface Props {
  employees: WorkfolioEmployee[];
  onSelectEmployee: (name: string) => void;
}

export default function WorkfolioEmployeeGrid({ employees, onSelectEmployee }: Props) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3">
      {employees.map((emp) => (
        <WorkfolioEmployeeCard
          key={emp.name}
          employee={emp}
          onClick={() => onSelectEmployee(emp.name)}
        />
      ))}
    </div>
  );
}
