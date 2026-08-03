// GLOBAL DATA STATE
let rawData = [];
let projects = [];
let team = {};
let areas = {};
let clients = new Set();

// Chart instances
let projectChart = null;
let areaChart = null;

// Selected project in Assistant
let selectedProjectForAssistant = null;

// Default Google Sheets URL
const DEFAULT_SHEET_URL = "https://docs.google.com/spreadsheets/d/14sMD0uN9_ahiGUa-CVw56Ns7jgM1Y0gbHEoO5hwGUtM/edit?usp=sharing";

document.addEventListener("DOMContentLoaded", () => {
    initApp();
});

function initApp() {
    // Load URL from localStorage or use default
    const savedUrl = localStorage.getItem("tuxdi_sheet_url") || DEFAULT_SHEET_URL;
    document.getElementById("sheet-url-input").value = savedUrl;

    // Setup event listeners
    document.getElementById("btn-sync").addEventListener("click", () => fetchAndLoadData());
    document.getElementById("file-upload").addEventListener("change", handleLocalFileUpload);
    document.getElementById("btn-clear-filters").addEventListener("click", clearFilters);
    
    // Filter change listeners
    document.getElementById("filter-client").addEventListener("change", applyFilters);
    document.getElementById("filter-type").addEventListener("change", applyFilters);
    document.getElementById("filter-state").addEventListener("change", applyFilters);

    // Area filter buttons for team table
    document.getElementById("area-filters").addEventListener("click", handleAreaFilterClick);

    // Lucide Icons initialization
    lucide.createIcons();

    // Initial load
    fetchAndLoadData();
}

// PARSE URL & FETCH
async function fetchAndLoadData() {
    const urlInput = document.getElementById("sheet-url-input").value.trim();
    if (!urlInput) {
        showErrorAlert("Por favor ingresa una URL válida de Google Sheets.");
        return;
    }

    // Save URL to localStorage
    localStorage.setItem("tuxdi_sheet_url", urlInput);

    // Get CSV URL
    const csvUrl = getCsvUrl(urlInput);
    if (!csvUrl) {
        showErrorAlert("URL no válida. Asegúrate de copiar el enlace de Google Sheets.");
        return;
    }

    showLoadingState(true);

    try {
        let fetchUrl = csvUrl;
        // Bypasses CORS using the server.js proxy if running on a local server
        if (window.location.protocol.startsWith('http')) {
            fetchUrl = `/api/sheet?url=${encodeURIComponent(csvUrl)}`;
        }

        const response = await fetch(fetchUrl);
        if (!response.ok) {
            let errorText = `Error HTTP ${response.status}`;
            try {
                const errJson = await response.json();
                if (errJson && errJson.error) {
                    errorText = errJson.error;
                }
            } catch (e) {
                try {
                    const text = await response.text();
                    if (text) errorText = text.substring(0, 150);
                } catch (any) {}
            }
            throw new Error(errorText);
        }
        
        const csvText = await response.text();
        parseCSVData(csvText);
        
        updateConnectionStatus(true);
        processAndRender();
    } catch (error) {
        console.error("Fetch error:", error);
        updateConnectionStatus(false);
        showErrorAlert(`No se pudo sincronizar en vivo. Revisa los permisos de la planilla o intenta cargar el archivo CSV manualmente.<br><small>${error.message}</small>`);
    } finally {
        showLoadingState(false);
    }
}

// Get Google Sheets CSV Export URL
function getCsvUrl(url) {
    const sheetIdMatch = url.match(/\/d\/([a-zA-Z0-9-_]+)/);
    if (!sheetIdMatch) return null;
    const sheetId = sheetIdMatch[1];
    
    let gid = '139642832'; // Default to known gid
    const gidMatch = url.match(/[#&?]gid=([0-9]+)/);
    if (gidMatch) {
        gid = gidMatch[1];
    }
    
    return `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=csv&gid=${gid}`;
}

// LOCAL FILE FALLBACK
function handleLocalFileUpload(event) {
    const file = event.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = function(e) {
        const csvText = e.target.result;
        parseCSVData(csvText);
        updateConnectionStatus(true, "Archivo Local");
        processAndRender();
    };
    reader.readAsText(file);
}

// PARSE CSV TEXT INTO ARRAYS
function parseCSVData(csvText) {
    // Split lines by newline
    const lines = csvText.split(/\r?\n/);
    rawData = [];
    
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line) continue;
        
        // Simple CSV parse with quotes
        const row = parseCsvLine(line);
        rawData.push(row);
    }
}

function parseCsvLine(line) {
    let result = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
        let char = line[i];
        if (char === '"') {
            inQuotes = !inQuotes;
        } else if (char === ',' && !inQuotes) {
            result.push(current);
            current = '';
        } else {
            current += char;
        }
    }
    result.push(current);
    return result;
}

// PROCESS RAW DATA
function processAndRender() {
    if (rawData.length < 2) return;

    const row0 = rawData[0]; // Areas (Fila 0)
    const row1 = rawData[1]; // Headers & Nombres (Fila 1)

    // Clear previous state
    projects = [];
    team = {};
    clients.clear();
    areas = {};

    // 1. Identify Period and Days Left
    const period = row0[0] || "agosto/2026";
    const daysLeft = row0[1] || "21 días restantes";
    document.getElementById("display-period").innerText = period;
    document.getElementById("display-days-left").innerText = daysLeft;

    // 2. Identify Team Members and their Areas from row 0 & row 1
    // People columns start at index 8 and repeat in pairs (Asignado, Dedicado)
    const teamCols = [];
    for (let c = 8; c < row1.length; c += 2) {
        const name = row1[c]?.trim();
        if (!name || name === "Proyectos" || name === "Total asignaciones" || name === "Desfase") continue;

        // Find Area by looking backward in row 0
        let area = "General";
        for (let lookup = c; lookup >= 8; lookup--) {
            if (row0[lookup] && row0[lookup].trim()) {
                area = row0[lookup].trim();
                break;
            }
        }

        teamCols.push({ name, area, colIdx: c });
        
        // Initialize Team Member object
        team[name] = {
            name,
            area,
            capacity: 160, // default, will be overwritten by 'Total asignaciones' row
            assigned: 0,
            dedicated: 0,
            projects: []
        };

        if (!areas[area]) {
            areas[area] = { name: area, capacity: 0, assigned: 0, dedicated: 0 };
        }
    }

    // 3. Find Totals row & Desfase row at the bottom
    let totalRow = null;
    let desfaseRow = null;
    let projectEndIndex = rawData.length;

    for (let i = 2; i < rawData.length; i++) {
        const firstCol = rawData[i][0]?.trim().toLowerCase();
        if (firstCol && firstCol.includes("total asignaciones")) {
            totalRow = rawData[i];
            projectEndIndex = Math.min(projectEndIndex, i);
        } else if (firstCol && firstCol.includes("desfase")) {
            desfaseRow = rawData[i];
            projectEndIndex = Math.min(projectEndIndex, i);
        } else if (firstCol && (firstCol.includes("vacaciones") || firstCol.includes("cumpleaños"))) {
            projectEndIndex = Math.min(projectEndIndex, i);
        }
    }

    // Update Team capacity from Total Row
    if (totalRow) {
        teamCols.forEach(col => {
            const capVal = parseFloat(totalRow[col.colIdx]);
            if (!isNaN(capVal) && team[col.name]) {
                team[col.name].capacity = capVal;
            }
        });
    }

    // 4. Parse Project Rows
    for (let i = 2; i < projectEndIndex; i++) {
        const row = rawData[i];
        const client = row[0]?.trim();
        const projectName = row[1]?.trim();
        const type = row[2]?.trim();
        const state = row[3]?.trim();
        
        if (!projectName) continue; // Skip empty rows

        if (client) clients.add(client);

        const approved = parseFloat(row[4]) || 0;
        const dedicated = parseFloat(row[6]) || 0;
        
        const projectAssignments = {};
        let projectTotalAssigned = 0;
        let projectTotalDedicated = 0;

        // Parse individual person hours for this project
        teamCols.forEach(col => {
            const assignedHrs = parseFloat(row[col.colIdx]) || 0;
            const dedicatedHrs = parseFloat(row[col.colIdx + 1]) || 0;

            if (assignedHrs > 0 || dedicatedHrs > 0) {
                projectAssignments[col.name] = {
                    assigned: assignedHrs,
                    dedicated: dedicatedHrs
                };
                
                projectTotalAssigned += assignedHrs;
                projectTotalDedicated += dedicatedHrs;

                // Accumulate to individual totals
                team[col.name].assigned += assignedHrs;
                team[col.name].dedicated += dedicatedHrs;
                team[col.name].projects.push({
                    name: projectName,
                    client: client,
                    assigned: assignedHrs,
                    dedicated: dedicatedHrs
                });
            }
        });

        projects.push({
            client: client || "Interno",
            name: projectName,
            type: type || "N/A",
            state: state || "Ready",
            approved: approved,
            assigned: projectTotalAssigned,
            dedicated: projectTotalDedicated,
            desfase: approved - projectTotalDedicated, // Aprobado - Dedicado
            assignments: projectAssignments
        });
    }

    // Recalculate areas capacity and allocation
    Object.values(team).forEach(member => {
        if (areas[member.area]) {
            areas[member.area].capacity += member.capacity;
            areas[member.area].assigned += member.assigned;
            areas[member.area].dedicated += member.dedicated;
        }
    });

    // Populate filter selectors once
    populateFilters();

    // Apply filters and render UI
    applyFilters();
}

// POPULATE FILTER DROPDOWNS
function populateFilters() {
    const clientSelect = document.getElementById("filter-client");
    
    // Clear and keep "Todos"
    clientSelect.innerHTML = '<option value="all">Todos los Clientes</option>';
    
    // Sort and append
    Array.from(clients).sort().forEach(client => {
        const option = document.createElement("option");
        option.value = client;
        option.innerText = client;
        clientSelect.appendChild(option);
    });
}

// APPLY FILTERS
function applyFilters() {
    const selectedClient = document.getElementById("filter-client").value;
    const selectedType = document.getElementById("filter-type").value;
    const selectedState = document.getElementById("filter-state").value;

    // Filter projects
    const filteredProjects = projects.filter(p => {
        const matchClient = selectedClient === "all" || p.client === selectedClient;
        const matchType = selectedType === "all" || p.type === selectedType;
        const matchState = selectedState === "all" || p.state === selectedState;
        return matchClient && matchType && matchState;
    });

    // Recalculate team hours based on filtered projects
    const filteredTeam = {};
    Object.keys(team).forEach(name => {
        filteredTeam[name] = {
            ...team[name],
            assigned: 0,
            dedicated: 0,
            projects: []
        };
    });

    filteredProjects.forEach(p => {
        Object.entries(p.assignments).forEach(([name, hours]) => {
            if (filteredTeam[name]) {
                filteredTeam[name].assigned += hours.assigned;
                filteredTeam[name].dedicated += hours.dedicated;
                filteredTeam[name].projects.push({
                    name: p.name,
                    client: p.client,
                    assigned: hours.assigned,
                    dedicated: hours.dedicated
                });
            }
        });
    });

    // Calculate dynamic area hours for filtered projects
    const filteredAreas = {};
    Object.keys(areas).forEach(a => {
        filteredAreas[a] = {
            ...areas[a],
            assigned: 0,
            dedicated: 0
        };
    });
    
    Object.values(filteredTeam).forEach(member => {
        if (filteredAreas[member.area]) {
            filteredAreas[member.area].assigned += member.assigned;
            filteredAreas[member.area].dedicated += member.dedicated;
        }
    });

    // Render Metrics and Charts
    renderKPIs(filteredProjects, filteredTeam);
    renderCharts(filteredProjects, filteredAreas);
    renderTeamTable(filteredTeam);
    renderAssistant(filteredProjects, filteredTeam);

    // Update timestamp
    const now = new Date();
    document.getElementById("last-updated").innerText = `Última actualización: ${now.toLocaleTimeString()}`;
}

// RENDER KPIS
function renderKPIs(filteredProjects, filteredTeam) {
    // 1. Total Approved Hours
    const totalApproved = filteredProjects.reduce((sum, p) => sum + p.approved, 0);
    document.getElementById("kpi-approved").innerHTML = `${totalApproved.toLocaleString()} <span class="unit">h</span>`;

    // 2. Total Assigned Hours
    const totalAssigned = filteredProjects.reduce((sum, p) => sum + p.assigned, 0);
    document.getElementById("kpi-assigned").innerHTML = `${totalAssigned.toLocaleString()} <span class="unit">h</span>`;

    // 3. Unassigned Hours
    let totalUnassigned = 0;
    filteredProjects.forEach(p => {
        if (p.assigned < p.approved) {
            totalUnassigned += (p.approved - p.assigned);
        }
    });

    const unassignedCard = document.getElementById("kpi-unassigned-card");
    const unassignedVal = document.getElementById("kpi-unassigned");
    unassignedVal.innerHTML = `${totalUnassigned.toLocaleString()} <span class="unit">h</span>`;
    
    if (totalUnassigned > 0) {
        unassignedCard.className = "kpi-card glass border-warning-accent";
        document.getElementById("kpi-unassigned-sub").innerText = "Falta asignar a colaboradores";
        document.getElementById("kpi-unassigned-sub").className = "kpi-subtext text-warning";
    } else {
        unassignedCard.className = "kpi-card glass";
        document.getElementById("kpi-unassigned-sub").innerText = "Todo el presupuesto distribuido";
        document.getElementById("kpi-unassigned-sub").className = "kpi-subtext";
    }

    // 4. Team Workload Occupancy
    const totalCapacity = Object.values(filteredTeam).reduce((sum, m) => sum + m.capacity, 0);
    const occupancyPercent = totalCapacity > 0 ? Math.round((totalAssigned / totalCapacity) * 100) : 0;
    
    document.getElementById("kpi-occupancy").innerText = `${occupancyPercent}%`;
    const fill = document.getElementById("kpi-occupancy-fill");
    fill.style.width = `${Math.min(occupancyPercent, 100)}%`;
    
    // Color thresholds for occupancy
    if (occupancyPercent > 100) {
        fill.className = "progress-fill text-danger-bg";
        document.getElementById("kpi-occupancy-sub").className = "kpi-subtext text-danger";
        document.getElementById("kpi-occupancy-sub").innerText = "Sobrecarga de capacidad";
    } else if (occupancyPercent >= 80) {
        fill.className = "progress-fill text-success-bg";
        document.getElementById("kpi-occupancy-sub").className = "kpi-subtext text-success";
        document.getElementById("kpi-occupancy-sub").innerText = "Ocupación óptima";
    } else if (occupancyPercent >= 50) {
        fill.className = "progress-fill text-info-bg";
        document.getElementById("kpi-occupancy-sub").className = "kpi-subtext text-info";
        document.getElementById("kpi-occupancy-sub").innerText = "Ocupación media";
    } else {
        fill.className = "progress-fill text-warning-bg";
        document.getElementById("kpi-occupancy-sub").className = "kpi-subtext text-warning";
        document.getElementById("kpi-occupancy-sub").innerText = "Baja ocupación (capacidad libre)";
    }
}

// RENDER CHARTS USING CHART.JS
function renderCharts(filteredProjects, filteredAreas) {
    const themeText = '#f3f4f6';
    const themeGrid = 'rgba(255, 255, 255, 0.06)';

    // Chart 1: Project Hours Bar Chart
    const projCanvas = document.getElementById("projectHoursChart");
    if (projectChart) projectChart.destroy();

    // Sort projects by approved hours descending
    const sortedProjs = [...filteredProjects].sort((a, b) => b.approved - a.approved).slice(0, 12); // top 12 projects
    const labels = sortedProjs.map(p => p.name.length > 15 ? p.name.substring(0, 15) + '..' : p.name);
    const approvedData = sortedProjs.map(p => p.approved);
    const assignedData = sortedProjs.map(p => p.assigned);

    projectChart = new Chart(projCanvas, {
        type: 'bar',
        data: {
            labels: labels,
            datasets: [
                {
                    label: 'Aprobado (Presupuesto)',
                    data: approvedData,
                    backgroundColor: 'rgba(99, 102, 241, 0.5)',
                    borderColor: '#6366f1',
                    borderWidth: 1,
                    borderRadius: 4
                },
                {
                    label: 'Asignado (Equipo)',
                    data: assignedData,
                    backgroundColor: 'rgba(16, 185, 129, 0.5)',
                    borderColor: '#10b981',
                    borderWidth: 1,
                    borderRadius: 4
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: {
                    labels: { color: themeText, font: { family: 'Plus Jakarta Sans', weight: '600', size: 11 } }
                },
                tooltip: {
                    padding: 12,
                    fontFamily: 'Plus Jakarta Sans'
                }
            },
            scales: {
                x: {
                    grid: { display: false },
                    ticks: { color: themeText, font: { family: 'Plus Jakarta Sans', size: 10 } }
                },
                y: {
                    grid: { color: themeGrid },
                    ticks: { color: themeText, font: { family: 'Plus Jakarta Sans' } }
                }
            }
        }
    });

    // Chart 2: Area Capacity Polar Area Chart
    const areaCanvas = document.getElementById("areaOccupancyChart");
    if (areaChart) areaChart.destroy();

    const areaLabels = Object.keys(filteredAreas);
    const areaOccupancyData = Object.values(filteredAreas).map(a => {
        return a.capacity > 0 ? Math.round((a.assigned / a.capacity) * 100) : 0;
    });

    areaChart = new Chart(areaCanvas, {
        type: 'radar',
        data: {
            labels: areaLabels,
            datasets: [{
                label: '% Ocupación por Área',
                data: areaOccupancyData,
                backgroundColor: 'rgba(6, 182, 212, 0.2)',
                borderColor: '#06b6d4',
                pointBackgroundColor: '#06b6d4',
                pointBorderColor: '#fff',
                borderWidth: 2
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { display: false },
                tooltip: { fontFamily: 'Plus Jakarta Sans' }
            },
            scales: {
                r: {
                    angleLines: { color: themeGrid },
                    grid: { color: themeGrid },
                    pointLabels: { color: themeText, font: { family: 'Plus Jakarta Sans', weight: '600', size: 11 } },
                    ticks: {
                        backdropColor: 'transparent',
                        color: themeText,
                        font: { size: 9 },
                        stepSize: 20
                    },
                    suggestedMin: 0,
                    suggestedMax: 100
                }
            }
        }
    });
}

// RENDER TEAM MEMBERS TABLE
function renderTeamTable(filteredTeam, activeAreaFilter = "all") {
    const tableBody = document.getElementById("team-table-body");
    tableBody.innerHTML = "";

    // Convert team object to array and sort by free hours descending (highest availability first)
    const teamArray = Object.values(filteredTeam).filter(member => {
        return activeAreaFilter === "all" || member.area === activeAreaFilter;
    });

    // Sort: Overloaded first, then by free hours descending
    teamArray.sort((a, b) => {
        const usageA = a.capacity > 0 ? (a.assigned / a.capacity) : 0;
        const usageB = b.capacity > 0 ? (b.assigned / b.capacity) : 0;
        
        // If overloaded, push to top
        if (usageA > 1 && usageB <= 1) return -1;
        if (usageB > 1 && usageA <= 1) return 1;
        
        // Otherwise, sort by free hours descending (highest free hours first)
        const freeA = a.capacity - a.assigned;
        const freeB = b.capacity - b.assigned;
        return freeB - freeA;
    });

    if (teamArray.length === 0) {
        tableBody.innerHTML = `<tr><td colspan="7" class="text-center" style="text-align:center; padding: 24px; color: var(--text-muted);">No hay colaboradores en esta área</td></tr>`;
        return;
    }

    teamArray.forEach(m => {
        const row = document.createElement("tr");

        const freeHours = m.capacity - m.assigned;
        const usePercentage = m.capacity > 0 ? Math.round((m.assigned / m.capacity) * 100) : 0;

        // Badge styles for utilization
        let badgeClass = "success";
        let barClass = "text-success-bg";
        if (usePercentage > 100) {
            badgeClass = "danger";
            barClass = "text-danger-bg";
        } else if (usePercentage < 50) {
            badgeClass = "warning";
            barClass = "text-warning-bg";
        } else if (usePercentage >= 80) {
            badgeClass = "primary";
            barClass = "text-primary-bg";
        }

        // Project chips HTML
        let projectChipsHTML = '<div class="project-chips">';
        if (m.projects.length === 0) {
            projectChipsHTML += '<span class="project-chip">Ninguno</span>';
        } else {
            // Deduplicate project names
            const projMap = {};
            m.projects.forEach(p => {
                projMap[p.name] = (projMap[p.name] || 0) + p.assigned;
            });
            Object.entries(projMap).forEach(([projName, hrs]) => {
                projectChipsHTML += `<span class="project-chip" title="${projName} (${hrs}h)">${projName} (${hrs}h)</span>`;
            });
        }
        projectChipsHTML += '</div>';

        // Free hours display text
        let freeHoursText = `${freeHours} h`;
        let freeHoursClass = "text-success";
        if (freeHours === 0) {
            freeHoursText = "Ocupado ✅";
            freeHoursClass = "text-muted";
        } else if (freeHours < 0) {
            freeHoursText = `Sobregarga (${Math.abs(freeHours)}h)`;
            freeHoursClass = "text-danger";
        }

        row.innerHTML = `
            <td class="name-cell">${m.name}</td>
            <td><span class="badge primary">${m.area}</span></td>
            <td>${m.capacity} h</td>
            <td>${m.assigned} h</td>
            <td>
                <div class="bar-container">
                    <div class="bar-wrapper">
                        <div class="bar-fill ${barClass}" style="width: ${Math.min(usePercentage, 100)}%"></div>
                    </div>
                    <span class="bar-percentage ${usePercentage > 100 ? 'text-danger' : ''}">${usePercentage}%</span>
                </div>
            </td>
            <td class="name-cell ${freeHoursClass}">${freeHoursText}</td>
            <td>${projectChipsHTML}</td>
        `;
        
        tableBody.appendChild(row);
    });
}

// HANDLE AREA FILTER BUTTONS
function handleAreaFilterClick(event) {
    const target = event.target;
    if (target.tagName !== "BUTTON") return;

    // Remove active class from sibling buttons
    const buttons = document.getElementById("area-filters").querySelectorAll("button");
    buttons.forEach(btn => btn.classList.remove("active"));
    
    // Add active class
    target.classList.add("active");
    
    // Filter table
    const area = target.getAttribute("data-area");
    renderTeamTable(team, area);
}

// RENDER ASSIGNMENT ASSISTANT
function renderAssistant(filteredProjects, filteredTeam) {
    const projectList = document.getElementById("unassigned-projects-list");
    projectList.innerHTML = "";

    // Filter projects with unassigned hours
    const unassignedProjs = filteredProjects.filter(p => p.assigned < p.approved);

    // Update summary alert
    const alertBox = document.getElementById("assistant-summary-alert");
    const alertText = document.getElementById("assistant-summary-text");

    if (unassignedProjs.length === 0) {
        alertBox.className = "alert-box success-alert";
        alertText.innerHTML = "<strong>¡Todo distribuido!</strong> No hay proyectos con horas aprobadas sin asignar a colaboradores.";
        projectList.innerHTML = `<div class="text-center" style="padding:16px; color:var(--text-muted); font-size:12px;">No hay proyectos pendientes</div>`;
        document.getElementById("suggestion-box").classList.add("hidden");
        return;
    } else {
        alertBox.className = "alert-box warning-alert";
        alertText.innerHTML = `Hay <strong>${unassignedProjs.length} proyectos</strong> con presupuesto aprobado que aún no han sido asignados completamente.`;
    }

    unassignedProjs.forEach(p => {
        const missingHours = p.approved - p.assigned;
        const item = document.createElement("div");
        item.className = "project-item";
        if (selectedProjectForAssistant && selectedProjectForAssistant.name === p.name) {
            item.classList.add("selected");
        }

        item.innerHTML = `
            <div class="proj-info-left">
                <span class="proj-title">${p.name}</span>
                <span class="proj-meta">${p.client} &bull; ${p.type}</span>
            </div>
            <div class="proj-info-right">
                <span class="unassigned-badge">+${missingHours} h</span>
                <i data-lucide="chevron-right" style="width:14px;height:14px;color:var(--text-muted);"></i>
            </div>
        `;

        item.addEventListener("click", () => {
            // Toggle selection
            const isSelected = item.classList.contains("selected");
            
            // Clear selections
            document.querySelectorAll(".project-item").forEach(el => el.classList.remove("selected"));
            
            if (isSelected) {
                selectedProjectForAssistant = null;
                document.getElementById("suggestion-box").classList.add("hidden");
            } else {
                item.classList.add("selected");
                selectedProjectForAssistant = p;
                showSuggestionsForProject(p, filteredTeam);
            }
        });

        projectList.appendChild(item);
    });

    // Re-initialize lucide icons inside dynamically created elements
    lucide.createIcons();

    // If we have a selected project that is still in the unassigned list, refresh suggestions
    if (selectedProjectForAssistant) {
        const stillUnassigned = unassignedProjs.find(p => p.name === selectedProjectForAssistant.name);
        if (stillUnassigned) {
            showSuggestionsForProject(stillUnassigned, filteredTeam);
        } else {
            selectedProjectForAssistant = null;
            document.getElementById("suggestion-box").classList.add("hidden");
        }
    }
}

// SHOW SUGGESTIONS FOR A PROJECT
function showSuggestionsForProject(project, filteredTeam) {
    const box = document.getElementById("suggestion-box");
    box.classList.remove("hidden");

    const nameSpan = document.getElementById("suggest-project-name");
    nameSpan.innerText = project.name;

    const missingHours = project.approved - project.assigned;
    const hoursSpan = document.getElementById("suggest-hours-needed");
    hoursSpan.innerText = `+${missingHours}h sin asignar`;

    const list = document.getElementById("suggestions-list");
    list.innerHTML = "";

    // Find profiles currently working on this project or typical profiles needed
    // Let's list all team members who have availability (free hours > 0)
    // We sort them by:
    // 1. Members of areas that are already working on this project (relevant skills).
    // 2. Available hours descending.
    const candidates = Object.values(filteredTeam)
        .map(member => {
            const freeHours = member.capacity - member.assigned;
            return {
                ...member,
                freeHours: freeHours
            };
        })
        .filter(c => c.freeHours > 0); // Only people with availability

    // Check which areas have assignments in this project already
    const activeAreasInProject = new Set();
    Object.keys(project.assignments).forEach(name => {
        if (filteredTeam[name]) {
            activeAreasInProject.add(filteredTeam[name].area);
        }
    });

    // Sort candidates
    candidates.sort((a, b) => {
        const isAreaARel = activeAreasInProject.has(a.area) ? 1 : 0;
        const isAreaBRel = activeAreasInProject.has(b.area) ? 1 : 0;
        
        if (isAreaARel !== isAreaBRel) {
            return isAreaBRel - isAreaARel; // Prioritize already active areas in project
        }
        
        return b.freeHours - a.freeHours; // Higher availability first
    });

    if (candidates.length === 0) {
        list.innerHTML = `<div style="font-size:12px; color:var(--text-danger); padding:8px 0;">No hay colaboradores con horas libres disponibles en el equipo. Todo el equipo está al 100% de ocupación o sobrecargado.</div>`;
        return;
    }

    candidates.forEach(c => {
        const div = document.createElement("div");
        div.className = "suggest-item";
        
        const isRelated = activeAreasInProject.has(c.area);
        const areaBadgeColor = isRelated ? 'badge success' : 'badge primary';
        
        div.innerHTML = `
            <div class="suggest-left">
                <span class="suggest-name">${c.name}</span>
                <div>
                    <span class="${areaBadgeColor}" style="font-size:9px; padding: 1px 4px;">${c.area}</span>
                    ${isRelated ? '<span style="font-size:9px; color:var(--color-success); margin-left:4px;">Perfil activo</span>' : ''}
                </div>
            </div>
            <div class="suggest-right">
                <span class="suggest-free-hours">${c.freeHours} h libres</span>
            </div>
        `;
        list.appendChild(div);
    });
}

// UTILITIES
function clearFilters() {
    document.getElementById("filter-client").value = "all";
    document.getElementById("filter-type").value = "all";
    document.getElementById("filter-state").value = "all";
    applyFilters();
}

function showLoadingState(isLoading) {
    const syncBtn = document.getElementById("btn-sync");
    const syncIcon = document.getElementById("sync-icon");
    if (isLoading) {
        syncBtn.disabled = true;
        syncIcon.style.animation = "spin 1s linear infinite";
    } else {
        syncBtn.disabled = false;
        syncIcon.style.animation = "none";
    }
}

function updateConnectionStatus(isLive, customText) {
    const indicator = document.getElementById("connection-status");
    const textEl = indicator.querySelector(".status-text");
    
    if (isLive) {
        indicator.className = "status-indicator live";
        textEl.innerText = customText || "Conectado";
    } else {
        indicator.className = "status-indicator offline";
        textEl.innerText = "Desconectado";
    }
}

function showErrorAlert(message) {
    // Show an alert inside the assistant content area for visibility
    const alertBox = document.getElementById("assistant-summary-alert");
    const alertText = document.getElementById("assistant-summary-text");
    
    alertBox.className = "alert-box warning-alert";
    alertText.innerHTML = `<span style="color:var(--color-danger);font-weight:700;">Error:</span> ${message}`;
}
