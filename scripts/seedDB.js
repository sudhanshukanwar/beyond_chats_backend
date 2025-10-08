const db = require('../config/database');
const fs = require('fs');
const path = require('path');
const pdfParse = require('pdf-parse');

const seedDatabase = async () => {
  try {
    console.log('Starting database seeding...');

    // Sample NCERT Physics content (simulated)
    const samplePDFs = [
      {
        filename: 'NCERT_Physics_Class11_Chapter1_Physical_World.pdf',
        original_name: 'NCERT Physics Class 11 - Chapter 1: Physical World',
        content: `
        Chapter 1: Physical World

        1.1 What is Physics?
        Physics is the study of matter, energy, and their interactions. It seeks to understand the fundamental principles that govern the natural world.

        1.2 Scope and Excitement of Physics
        Physics has a wide scope covering everything from the smallest particles to the largest structures in the universe. It includes:
        - Classical mechanics
        - Thermodynamics
        - Electromagnetism
        - Quantum mechanics
        - Relativity

        1.3 Physics, Technology and Society
        Physics has led to numerous technological advances that have transformed society. Examples include:
        - Electricity and electronics
        - Medical imaging
        - Communication systems
        - Transportation

        1.4 Fundamental Forces in Nature
        There are four fundamental forces:
        1. Gravitational force
        2. Electromagnetic force
        3. Strong nuclear force
        4. Weak nuclear force

        1.5 Nature of Physical Laws
        Physical laws are statements about the behavior of the natural world. They are:
        - Universal
        - Unchanging
        - Mathematical in nature
        - Testable through experiments
        `
      },
      {
        filename: 'NCERT_Physics_Class11_Chapter2_Units_and_Measurements.pdf',
        original_name: 'NCERT Physics Class 11 - Chapter 2: Units and Measurements',
        content: `
        Chapter 2: Units and Measurements

        2.1 Introduction
        Measurement is the comparison of a physical quantity with a standard unit. Accurate measurements are essential in physics.

        2.2 The International System of Units
        The SI system has seven base units:
        - Length: meter (m)
        - Mass: kilogram (kg)
        - Time: second (s)
        - Electric current: ampere (A)
        - Temperature: kelvin (K)
        - Amount of substance: mole (mol)
        - Luminous intensity: candela (cd)

        2.3 Measurement of Length
        Length can be measured using various instruments:
        - Ruler or scale
        - Vernier calipers
        - Screw gauge
        - Optical instruments

        2.4 Measurement of Mass
        Mass is measured using:
        - Beam balance
        - Electronic balance
        - Spring balance

        2.5 Measurement of Time
        Time can be measured using:
        - Pendulum clocks
        - Quartz clocks
        - Atomic clocks

        2.6 Accuracy, Precision of Instruments and Errors in Measurement
        Accuracy refers to how close a measurement is to the true value.
        Precision refers to how close repeated measurements are to each other.
        Errors can be systematic or random.

        2.7 Significant Figures
        Significant figures are the digits in a number that carry meaning contributing to its precision.
        Rules for significant figures:
        1. All non-zero digits are significant
        2. Zeros between non-zero digits are significant
        3. Leading zeros are not significant
        4. Trailing zeros in a decimal number are significant
        `
      },
      {
        filename: 'NCERT_Physics_Class11_Chapter3_Motion_in_a_Straight_Line.pdf',
        original_name: 'NCERT Physics Class 11 - Chapter 3: Motion in a Straight Line',
        content: `
        Chapter 3: Motion in a Straight Line

        3.1 Introduction
        Motion is the change in position of an object with respect to time. When an object moves along a straight line, it is called rectilinear motion.

        3.2 Position, Path Length and Displacement
        Position: The location of an object at a particular time.
        Path length: The total distance traveled by an object.
        Displacement: The change in position of an object.

        3.3 Average Velocity and Average Speed
        Average velocity = Total displacement / Total time
        Average speed = Total distance / Total time

        3.4 Instantaneous Velocity and Speed
        Instantaneous velocity is the velocity at a particular instant of time.
        Instantaneous speed is the magnitude of instantaneous velocity.

        3.5 Acceleration
        Acceleration is the rate of change of velocity with time.
        a = dv/dt

        3.6 Kinematic Equations for Uniformly Accelerated Motion
        For uniformly accelerated motion:
        v = u + at
        s = ut + (1/2)at²
        v² = u² + 2as
        s = (u + v)t/2

        3.7 Relative Velocity
        Relative velocity is the velocity of one object with respect to another.
        VAB = VA - VB

        3.8 Graphical Representation of Motion
        Motion can be represented graphically using:
        - Position-time graphs
        - Velocity-time graphs
        - Acceleration-time graphs
        `
      }
    ];

    // Insert sample PDFs
    for (const pdf of samplePDFs) {
      const [result] = await db.execute(
        'INSERT INTO pdfs (filename, original_name, file_path, file_size, is_seeded) VALUES (?, ?, ?, ?, ?)',
        [pdf.filename, pdf.original_name, `uploads/pdfs/${pdf.filename}`, pdf.content.length, true]
      );

      const pdfId = result.insertId;

      // Split content into chunks (simulate pages)
      const pages = pdf.content.split('\n\n').filter(page => page.trim().length > 0);
      
      for (let i = 0; i < pages.length; i++) {
        const pageText = pages[i].trim();
        if (pageText.length > 0) {
          await db.execute(
            'INSERT INTO pdf_chunks (pdf_id, page_number, chunk_text, chunk_index) VALUES (?, ?, ?, ?)',
            [pdfId, i + 1, pageText, i]
          );
        }
      }

      console.log(`Seeded PDF: ${pdf.original_name}`);
    }

    console.log('Database seeding completed successfully!');
    console.log(`Seeded ${samplePDFs.length} PDFs with content chunks.`);

  } catch (error) {
    console.error('Error seeding database:', error);
    throw error;
  }
};

// Run seeding if this file is executed directly
if (require.main === module) {
  seedDatabase()
    .then(() => {
      console.log('Seeding completed');
      process.exit(0);
    })
    .catch((error) => {
      console.error('Seeding failed:', error);
      process.exit(1);
    });
}

module.exports = seedDatabase;
