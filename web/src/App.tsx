import { BrowserRouter, Route, Routes } from "react-router-dom";
import "./styles/app.css";
import { Landing } from "./pages/Landing";
import { Cabinet } from "./pages/Cabinet";
import { DrillRun } from "./pages/DrillRun";

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/house" element={<Cabinet />} />
        <Route path="/drills/:key" element={<DrillRun />} />
        <Route path="*" element={<Landing />} />
      </Routes>
    </BrowserRouter>
  );
}
