"""Hand-written SYNTHETIC content for CSC2201 Operating Systems test fixtures.

Nothing here is a real MUJ examination. Every question carries hand-assigned ground truth
(`topics`, `marks`, ...) that tests/evaluation compares against the pipeline output.
"""
LABEL = "SYNTHETIC TEST FIXTURE - NOT A REAL UNIVERSITY DOCUMENT"


def q(num, sub, text, marks, topics, type_, group=None, option=None, co=None, bl=None, context=None):
    return dict(number=num, sub=sub, text=text, marks=marks, topics=topics, type=type_, group=group,
                option=option, co=co, bl=bl, context=context)


HANDOUT_MODULES = [
    (1, "Introduction", "Operating system services; System calls; Interrupt; System boot; Operating system structure; Types of operating systems"),
    (2, "Process and Thread", "Process concept; Inter-process communication (IPC); Multithreading: Multithreaded models; Process scheduling concepts: Scheduling criteria, Scheduling algorithms"),
    (3, "Synchronization", "Critical section problem; Peterson solution; Synchronization hardware; Semaphores; Monitors; Classical problems of synchronization; Deadlock: Methods for handling deadlock"),
    (4, "Memory Management", "Address binding; Swapping; Contiguous memory allocation; Paging; Segmentation; Demand paging; Page replacement policies; Allocation of frames; Thrashing"),
    (5, "File System Interface and Implementation", "File concept; Access methods; Directory and disk structure; Allocation methods; Free space management; Disk scheduling algorithms; Swap space management"),
    (6, "Case Studies", "Linux; Android"),
]
LECTURE_PLAN = [
    ("1-3", "Operating system services, System calls, Interrupt, Types of operating systems"),
    ("4-6", "Process concept, Inter-process communication"),
    ("7-8", "Multithreading, Multithreaded models"),
    ("9-12", "Scheduling criteria, Scheduling algorithms"),
    ("13-17", "Critical section problem, Peterson solution, Semaphores, Monitors, Classical problems of synchronization"),
    ("18-21", "Deadlock, Methods for handling deadlock"),
    ("22-25", "Contiguous memory allocation, Paging, Segmentation"),
    ("26-29", "Demand paging, Page replacement policies, Thrashing"),
    ("30-34", "File concept, Allocation methods, Free space management"),
    ("35-36", "Disk scheduling algorithms"),
]
OUTCOMES = [
    ("CO1", "Describe the structure and services of an operating system."),
    ("CO2", "Apply process scheduling and synchronization techniques."),
    ("CO3", "Analyse memory management schemes."),
    ("CO4", "Evaluate file systems and disk scheduling."),
]

ETE_2023 = dict(
    file="CSC2201_ETE_2023-24", layout="single", exam="ETE", year="2023-24", date="14 May 2024", duration=180, max=50,
    questions=[
        q("1", "a", "Explain paging with a neat diagram.", 5, ["Paging"], "Theory"),
        q("1", "b", "Find the number of page faults using FIFO page replacement for the reference string 7, 0, 1, 2, 0, 3, 0, 4, 2, 3 with 3 frames.", 3, ["Page replacement policies"], "Numerical"),
        q("1", "c", "Define thrashing.", 2, ["Thrashing"], "Definition"),
        q("2", "a", "Processes P1, P2 and P3 arrive at time 0 with burst times 24, 3 and 3 ms. Calculate the average waiting time using FCFS scheduling.", 6, ["Scheduling algorithms"], "Numerical"),
        q("2", "b", "What is a critical section? State the conditions that a solution must satisfy.", 4, ["Critical section problem"], "Definition"),
        q("3", None, "Explain the Banker's algorithm for deadlock avoidance with an example.", 10, ["Methods for handling deadlock"], "Theory", "g3", "A"),
        q("4", None, "Compare paging and segmentation.", 10, ["Paging", "Segmentation"], "Comparison", "g3", "B"),
        q("5", "a", "Explain contiguous, linked and indexed file allocation methods.", 6, ["Allocation methods"], "Theory"),
        q("5", "b", "What are system calls?", 4, ["System calls"], "Definition"),
        q("6", None, "Write a program to solve the producer consumer problem using semaphores.", 10, ["Classical problems of synchronization", "Semaphores"], "Programming"),
    ])

ETE_2024 = dict(
    file="CSC2201_ETE_2024-25", layout="table", exam="ETE", year="2024-25", date="09 May 2025", duration=180, max=50,
    questions=[
        q("1", "a", "Describe the paging scheme and show how a logical address is translated into a physical address.", 6, ["Paging"], "Theory", co="CO3", bl="L2"),
        q("1", "b", "A system has 4 frames. Calculate the number of page faults for the reference string 1, 2, 3, 4, 1, 2, 5, 1, 2, 3, 4, 5 using LRU page replacement.", 4, ["Page replacement policies"], "Numerical", co="CO3", bl="L3"),
        q("2", "a", "Four processes arrive at time 0 with burst times 6, 8, 7 and 3 ms. Find the average waiting time using SJF scheduling.", 6, ["Scheduling algorithms"], "Numerical", co="CO2", bl="L3"),
        q("2", "b", "Explain Peterson's solution to the critical section problem.", 4, ["Peterson solution"], "Theory", co="CO2", bl="L2"),
        q("3", "a", "Discuss deadlock prevention and deadlock avoidance techniques.", 6, ["Methods for handling deadlock"], "Theory", co="CO2", bl="L2"),
        q("3", "b", "The disk queue is 98, 183, 37, 122, 14, 124, 65, 67 and the head is at 53. Calculate the total head movement using SSTF.", 4, ["Disk scheduling algorithms"], "Numerical", co="CO4", bl="L3"),
        q("4", "a", "Differentiate between a process and a thread.", 5, ["Process concept", "Multithreading"], "Comparison", co="CO2", bl="L4"),
        q("4", "b", "Explain the various file allocation methods with their advantages.", 5, ["Allocation methods"], "Theory", co="CO4", bl="L2"),
        q("5", "a", "Explain the dining philosophers problem and give a solution using semaphores.", 6, ["Classical problems of synchronization", "Semaphores"], "Theory", co="CO2", bl="L2"),
        q("5", "b", "Explain demand paging and the steps in handling a page fault.", 4, ["Demand paging"], "Theory", co="CO3", bl="L2"),
    ])

MTE_2024 = dict(
    file="CSC2201_MTE_2024-25", layout="two_column", exam="MTE", year="2024-25", date="04 March 2025", duration=90, max=30,
    questions=[
        q("1", None, "What is an operating system? List its services.", 4, ["Operating system services"], "Theory"),
        q("2", None, "Draw the process state diagram and explain each state.", 6, ["Process concept"], "Theory"),
        q("3", None, "Processes arrive at time 0 with burst times 10, 5 and 8 ms. Calculate the average waiting time using Round Robin with time quantum 4 ms.", 6, ["Scheduling algorithms"], "Numerical"),
        q("4", None, "Explain any three multithreaded models.", 6, ["Multithreaded models"], "Theory"),
        q("5", None, "Explain message passing and shared memory for inter-process communication.", 4, ["Inter-process communication"], "Theory"),
        q("6", None, "What is a semaphore? Explain its operations.", 4, ["Semaphores"], "Theory"),
    ])

MAKEUP_2022 = dict(
    file="CSC2201_MAKEUP_2022-23_scanned", layout="scanned", exam="MAKEUP", year="2022-23", date="20 June 2023", duration=180, max=40,
    questions=[
        q("1", None, "Explain the paging technique of memory management.", 5, ["Paging"], "Theory"),
        q("2", None, "Explain segmentation with an example.", 5, ["Segmentation"], "Theory"),
        q("3", None, "A logical address space has 64 pages of 1024 bytes each mapped onto 32 frames. Calculate the number of bits in the logical address.", 10, ["Paging"], "Numerical"),
        q("4", None, "What is deadlock? Explain the four necessary conditions.", 10, ["Deadlock"], "Theory"),
        q("5", None, "Explain FCFS, SCAN and C-SCAN disk scheduling algorithms.", 10, ["Disk scheduling algorithms"], "Theory"),
    ])

PAPERS = [ETE_2023, ETE_2024, MTE_2024, MAKEUP_2022]

ASSIGNMENT = dict(
    file="CSC2201_Assignment_2", questions=[
        q("1", None, "Find the number of page faults using FIFO page replacement for the reference string 2, 3, 2, 1, 5, 2, 4, 5, 3, 2 with 3 frames.", None, ["Page replacement policies"], "Numerical"),
        q("2", None, "Explain paging with a neat diagram.", None, ["Paging"], "Theory"),
        q("3", None, "Compare paging and segmentation.", None, ["Paging", "Segmentation"], "Comparison"),
        q("4", None, "What is swapping? Why is it used?", None, ["Swapping"], "Definition"),
        q("5", None, "Explain first fit, best fit and worst fit allocation strategies.", None, ["Contiguous memory allocation"], "Theory"),
    ])
TUTORIAL = dict(
    file="CSC2201_Tutorial_3", questions=[
        q("1", None, "Processes arrive at time 0 with burst times 5, 9 and 4 ms. Calculate the average waiting time using FCFS scheduling.", None, ["Scheduling algorithms"], "Numerical"),
        q("2", None, "The disk queue is 55, 58, 39, 18, 90, 160, 150, 38, 184 and the head is at 100. Calculate the total head movement using SSTF.", None, ["Disk scheduling algorithms"], "Numerical"),
        q("3", None, "Describe the Banker's algorithm used for deadlock avoidance.", None, ["Methods for handling deadlock"], "Theory"),
        q("4", None, "Explain the free space management techniques.", None, ["Free space management"], "Theory"),
    ])


def s(title, bullets=(), formula=None, diagram=False, notes=None, hidden=False):
    return dict(title=title, bullets=bullets, formula=formula, diagram=diagram, notes=notes, hidden=hidden)


LECTURE_7 = dict(file="CSC2201_Lecture_07_Memory_Management", slides=[
    s("Lecture 7: Memory Management", [(0, "CSC2201 Operating Systems"), (0, LABEL)]),
    s("Swapping", [(0, "Swapping moves a whole process between main memory and disk"), (0, "It frees memory so that other processes can run"), (1, "Swap out"), (1, "Swap in")]),
    s("Contiguous Memory Allocation", [(0, "Each process occupies one continuous region of memory"), (0, "First fit, best fit and worst fit choose a free hole"), (0, "External fragmentation leaves unusable gaps between regions")]),
    s("Non-contiguous Techniques", [(0, "Paging"), (0, "Segmentation"), (0, "Demand Paging"), (0, "Memory Protection Keys")], notes="These let the physical address space of a process be scattered."),
    s("Paging", [(0, "Paging divides logical memory into fixed size pages and physical memory into frames"), (0, "The page table maps each page number to a frame number"), (0, "A logical address is split into a page number and an offset")], formula="Physical address = (Frame number x Page size) + Offset", diagram=True, notes="Work through an example with 1 KB pages."),
    s("Address Bits in Paging", [(0, "Offset bits = log2(page size in bytes)"), (0, "Page number bits = log2(number of pages)"), (0, "Example: 64 pages of 1024 bytes each")], formula="Logical address bits = Page number bits + Offset bits"),
    s("Segmentation", [(0, "Segmentation divides a program into logical units such as code, stack and data"), (0, "Each segment has a base and a limit"), (0, "Segments differ in size, so external fragmentation can occur")], diagram=True),
    s("Demand Paging", [(0, "Demand paging loads a page only when it is referenced"), (0, "A page fault occurs when the page is not in memory"), (0, "The operating system finds a free frame, reads the page and restarts the instruction")], formula="Effective access time = (1 - p) x ma + p x page fault time"),
    s("Page Replacement Policies", [(0, "FIFO replaces the page that was loaded first"), (0, "LRU page replacement replaces the page unused for the longest time"), (0, "Optimal replaces the page that will not be used for the longest time"), (0, "Belady's anomaly: more frames can cause more faults with FIFO")]),
    s("Thrashing", [(0, "Thrashing means a process spends more time paging than executing"), (0, "The working set model limits it by giving each process enough frames")]),
    s("Course Logistics", [(0, "Next class the assignment on this unit is due"), (0, "The Banker's algorithm was covered in Lecture 6, so revise it before the quiz")]),
    s("Backup: Inverted Tables", [(0, "One entry per physical frame reduces table size"), (0, "Lookup needs a hash to stay fast")], hidden=True),
])
LECTURE_9 = dict(file="CSC2201_Lecture_09_File_and_Disk", slides=[
    s("Lecture 9: File Systems and Disk", [(0, "CSC2201 Operating Systems"), (0, LABEL)]),
    s("File Allocation Methods", [(0, "Contiguous allocation stores a file in consecutive blocks"), (0, "Linked allocation stores a pointer to the next block in each block"), (0, "Indexed allocation keeps all block pointers in one index block")], diagram=True),
    s("Free Space Management", [(0, "A bit vector marks each block as free or used"), (0, "A linked list connects all free blocks")]),
    s("Disk Scheduling Algorithms", [(0, "FCFS serves requests in arrival order"), (0, "SSTF serves the request closest to the current head position"), (0, "SCAN moves the head in one direction and then reverses"), (0, "C-SCAN returns to the start without serving requests on the way back")], formula="Total head movement = Sum of |next position - current position|"),
])
LECTURE_5 = dict(file="CSC2201_Lecture_05_Processes_and_Deadlock", pages=[
    ("CPU Scheduling Algorithms", ["FCFS scheduling runs processes in the order of arrival.", "Shortest Job First runs the process with the smallest burst time next.", "Round Robin gives each process a fixed time quantum in turn."], "Waiting time = Turnaround time - Burst time"),
    ("Critical Section Problem", ["A critical section is the part of a program that accesses shared data.", "A solution must satisfy mutual exclusion, progress and bounded waiting.", "Peterson's solution uses two shared variables, turn and flag, for two processes."], None),
    ("Semaphores", ["A semaphore is an integer variable accessed only through wait and signal.", "Semaphores solve the producer consumer problem and the dining philosophers problem."], None),
    ("Methods for Handling Deadlock", ["Deadlock prevention removes one of the four necessary conditions.", "Deadlock avoidance keeps the system in a safe state using the Banker's algorithm.", "Deadlock detection lets deadlock happen and then recovers."], "Need = Max - Allocation"),
    ("Process Concept", ["A process is a program in execution.", "Process states are new, ready, running, waiting and terminated."], None),
])
